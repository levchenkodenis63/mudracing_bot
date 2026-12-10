import { describe, expect, it } from 'vitest';
import { parseRegistryCsv } from '../src/import';
import {
  DUPLICATE_KEY_CSV,
  HEADER_EXTRA_COLUMN_CSV,
  HEADER_MISSING_CSV,
  HEADER_WRONG_ORDER_CSV,
  QUOTED_FIELD_CSV,
  QUOTE_UNTERMINATED_CSV,
  SAMPLE_CSV,
  SEMICOLON_BOM_CSV,
  TRAILING_EMPTY_FIELD_CSV,
} from './fixtures/import/data';

/**
 * K1. Адаптер CSV из Excel: заголовки, разделитель, BOM, кавычки.
 * Данные синтетические, файловая система и сеть не используются.
 */

describe('K1. Разбор CSV из Excel', () => {
  it('читает запятую, номера строк и обе колонки', () => {
    const parsed = parseRegistryCsv(SAMPLE_CSV);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.rows).toEqual([
      { line: 2, fields: ['Тестов Тест Тестович', '01.01'] },
      { line: 3, fields: ['Примерова Мария', '29.02'] },
      { line: 4, fields: ['Образцов Олег Петрович', '03.04'] },
    ]);
  });

  it('принимает UTF-8 BOM, точку с запятой и CRLF', () => {
    const parsed = parseRegistryCsv(SEMICOLON_BOM_CSV);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.rows).toEqual([
      { line: 2, fields: ['Тестов Тест Тестович', '01.01'] },
      { line: 3, fields: ['Примерова Мария', '29.02'] },
    ]);
  });

  it('отбрасывает завершающую пустую колонку Excel', () => {
    const parsed = parseRegistryCsv(TRAILING_EMPTY_FIELD_CSV);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.rows).toEqual([{ line: 2, fields: ['Тестов Тест', '01.01'] }]);
  });

  it('понимает кавычки с разделителем внутри поля', () => {
    const parsed = parseRegistryCsv(QUOTED_FIELD_CSV);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.rows).toEqual([{ line: 2, fields: ['Тестов, Тест', '01.01'] }]);
  });

  it('сохраняет повтор ключа как отдельные строки', () => {
    const parsed = parseRegistryCsv(DUPLICATE_KEY_CSV);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[1]?.line).toBe(3);
  });

  it('отклоняет пустой файл и неверные заголовки', () => {
    expect(parseRegistryCsv('')).toEqual({ ok: false, error: 'empty_input' });
    expect(parseRegistryCsv('   \n\n')).toEqual({ ok: false, error: 'empty_input' });
    expect(parseRegistryCsv(HEADER_WRONG_ORDER_CSV)).toEqual({
      ok: false,
      error: 'header_invalid',
    });
    expect(parseRegistryCsv(HEADER_EXTRA_COLUMN_CSV)).toEqual({
      ok: false,
      error: 'header_invalid',
    });
    expect(parseRegistryCsv(HEADER_MISSING_CSV)).toEqual({
      ok: false,
      error: 'header_invalid',
    });
  });

  it('отклоняет незакрытую кавычку', () => {
    expect(parseRegistryCsv(QUOTE_UNTERMINATED_CSV)).toEqual({
      ok: false,
      error: 'unterminated_quote',
    });
  });
});

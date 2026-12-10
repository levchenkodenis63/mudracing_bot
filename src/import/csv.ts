import type { CsvError } from './types';

/**
 * Разбор CSV-экспорта листа Excel.
 *
 * Разделитель — запятая или точка с запятой — определяется по строке
 * заголовков. Допускается UTF-8 BOM, кавычки с `""`, переводы строк
 * внутри кавычек и завершающие пустые колонки. Первая непустая строка
 * обязана содержать заголовки `Ф.И.О.` и `Дата` в этом порядке.
 */

export interface CsvRow {
  /** Номер физической строки файла, начиная с 1. */
  line: number;
  /** Значения как в файле; пустые завершающие колонки отброшены. */
  fields: string[];
}

export type CsvParseResult = { ok: true; rows: CsvRow[] } | { ok: false; error: CsvError };

const EXPECTED_HEADER: readonly [string, string] = ['Ф.И.О.', 'Дата'];
const DELIMITERS: readonly string[] = [',', ';'];

interface ScanRecord {
  line: number;
  fields: string[];
}

type ScanResult = { ok: true; records: ScanRecord[] } | { ok: false; error: 'unterminated_quote' };

function scanRecords(text: string, delimiter: string): ScanResult {
  const records: ScanRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;

    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else if (char === '\n') {
        field += '\n';
        line += 1;
      } else if (char === '\r') {
        if (text[index + 1] === '\n') {
          field += '\r\n';
          index += 1;
        } else {
          field += '\r';
        }
        line += 1;
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"' && field === '') {
      inQuotes = true;
      continue;
    }
    if (char === delimiter) {
      fields.push(field);
      field = '';
      continue;
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') {
        index += 1;
      }
      fields.push(field);
      records.push({ line: recordLine, fields });
      fields = [];
      field = '';
      line += 1;
      recordLine = line;
      continue;
    }
    field += char;
  }

  if (inQuotes) {
    return { ok: false, error: 'unterminated_quote' };
  }
  if (field !== '' || fields.length > 0) {
    fields.push(field);
    records.push({ line: recordLine, fields });
  }
  return { ok: true, records };
}

function isBlankRecord(record: ScanRecord): boolean {
  return record.fields.every((value) => value.trim() === '');
}

function isExpectedHeader(record: ScanRecord): boolean {
  const fields = record.fields.map((value) => value.trim());
  return (
    fields.length === EXPECTED_HEADER.length &&
    fields[0] === EXPECTED_HEADER[0] &&
    fields[1] === EXPECTED_HEADER[1]
  );
}

/** Завершающие пустые колонки Excel добавляет сам; две колонки сохраняются всегда. */
function dropTrailingEmpty(fields: string[]): string[] {
  let end = fields.length;
  while (end > 2 && fields[end - 1] === '') {
    end -= 1;
  }
  return fields.slice(0, end);
}

export function parseRegistryCsv(text: string): CsvParseResult {
  const content = text.replace(/^\uFEFF/u, '');
  if (content.trim() === '') {
    return { ok: false, error: 'empty_input' };
  }

  for (const delimiter of DELIMITERS) {
    const scan = scanRecords(content, delimiter);
    if (!scan.ok) {
      return { ok: false, error: 'unterminated_quote' };
    }
    const header = scan.records.find((record) => !isBlankRecord(record));
    if (header === undefined || !isExpectedHeader(header)) {
      continue;
    }
    const rows: CsvRow[] = scan.records
      .filter((record) => !isBlankRecord(record))
      .slice(1)
      .map((record) => ({
        line: record.line,
        fields: dropTrailingEmpty(record.fields),
      }));
    return { ok: true, rows };
  }

  return { ok: false, error: 'header_invalid' };
}

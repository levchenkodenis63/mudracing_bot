/**
 * Типы локального импорта реестра (TSK-003).
 *
 * Импорт только добавляет новые карточки. Отчёт содержит номера строк,
 * статусы и причины без ФИО и дат. Исходный CSV не изменяется.
 */

/** Ошибки разбора одной строки CSV. */
export type RowIssue =
  | 'columns'
  | 'name_parts'
  | 'name_too_long'
  | 'date_format'
  | 'date_invalid';

/** Статус строки: план проверки или результат применения. */
export type ImportStatus = 'create' | 'created' | 'skip' | 'duplicate' | 'error';

/** Причина статуса строки. */
export type ImportReason =
  | 'new_card'
  | 'already_in_registry'
  | 'duplicate_in_file'
  | 'undated_name_match'
  | 'dated_name_without_date'
  | 'file_has_dated_row'
  | 'save_failed'
  | RowIssue;

export interface ImportName {
  lastName: string;
  firstName: string;
  middleName: string | null;
}

/** Строка отчёта: номер строки, статус и причина без персональных данных. */
export interface ReportRow {
  line: number;
  status: ImportStatus;
  reason: ImportReason;
}

export interface ImportReport {
  /** `true` — карточки добавлены; `false` — предварительная проверка. */
  applied: boolean;
  rows: ReportRow[];
  counts: Record<string, number>;
  hasErrors: boolean;
}

/** Ошибки структуры CSV до проверки строк. */
export type CsvError = 'empty_input' | 'header_invalid' | 'unterminated_quote';

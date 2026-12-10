/**
 * Типы локального импорта реестра (TSK-003).
 *
 * План и отчёт не содержат ФИО и дат: только номера строк, статусы,
 * причины и внутренние идентификаторы карточек. Исходный CSV остаётся
 * в защищённом локальном каталоге и повторно читается при применении.
 */

export const PLAN_FORMAT = 'racebirthday-import-plan';
export const PLAN_VERSION = 1;

/** Ошибки разбора одной строки CSV. */
export type RowIssue =
  | 'columns'
  | 'name_parts'
  | 'name_too_long'
  | 'date_format'
  | 'date_invalid';

/** Статус строки в предварительном плане. */
export type RowStatus = 'create' | 'existing' | 'duplicate' | 'needs_decision' | 'error';

/** Причина статуса строки. */
export type RowReason =
  | 'new_card'
  | 'card_exists'
  | 'duplicate_in_file'
  | 'name_without_date'
  | 'name_matches_dated_card'
  | 'name_matches_undated_card'
  | 'name_conflict_in_file'
  | RowIssue;

export interface ImportName {
  lastName: string;
  firstName: string;
  middleName: string | null;
}

/** Явная локальная цель: имя базы из конфигурации и каталог состояния D1. */
export interface ImportTarget {
  database: string;
  persistTo: string;
}

export interface PlanRow {
  line: number;
  status: RowStatus;
  reason: RowReason;
  /** Стабильный ID создания; задан только для статуса `create`. */
  rowId?: string;
  /** Найденная карточка при статусе `existing`. */
  cardId?: string | null;
}

/** Явная актуализация существующей карточки: оператор указывает цель и версию. */
export interface PlanUpdate {
  line: number;
  athleteId: string;
  expectedVersion: number;
}

export interface ImportPlan {
  format: typeof PLAN_FORMAT;
  version: typeof PLAN_VERSION;
  createdAt: string;
  input: { name: string; sha256: string };
  target: ImportTarget;
  rows: PlanRow[];
  /** Подтверждения оператора для строк со статусом `needs_decision`. */
  decisions: Record<string, 'create'>;
  updates: PlanUpdate[];
}

/** Итоговый статус строки при применении плана. */
export type ApplyStatus =
  | 'created'
  | 'updated'
  | 'existing'
  | 'duplicate'
  | 'already_applied'
  | 'pending_decision'
  | 'error';

export type ApplyReason =
  | RowReason
  | 'already_applied'
  | 'card_missing'
  | 'card_archived'
  | 'version_conflict'
  | 'key_conflict'
  | 'write_missed'
  | 'row_missing'
  | 'row_id_mismatch'
  | 'update_target_invalid'
  | 'duplicate_update_target'
  | 'card_updated';

export type ReportStatus = RowStatus | ApplyStatus;
export type ReportReason = RowReason | ApplyReason;

/** Строка отчёта: номер строки и причина без персональных данных. */
export interface ReportRow {
  line: number;
  status: ReportStatus;
  reason: ReportReason;
  cardId?: string | null;
}

export interface ImportReport {
  command: 'plan' | 'apply';
  input: { name: string; sha256: string };
  target: ImportTarget;
  rows: ReportRow[];
  counts: Record<string, number>;
  blocked: boolean;
}

/** Ошибки структуры CSV до построения плана. */
export type CsvError = 'empty_input' | 'header_invalid' | 'unterminated_quote';

/** Ошибки применения плана. */
export type ApplyFailure = 'plan_invalid' | 'input_mismatch' | 'target_mismatch';

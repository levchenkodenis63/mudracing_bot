/**
 * Публичный интерфейс локального импорта реестра (TSK-003).
 */

export { cardNameKey, classifyRows } from './classify';
export type { ClassifiedRow } from './classify';

export { parseRegistryCsv } from './csv';
export type { CsvParseResult, CsvRow } from './csv';

export { nameKey, normalizeNamePart, splitFullName } from './normalize';

export { buildReport, formatReport, reasonLabel } from './report';

export { evaluateRow } from './rows';
export type { EvaluatedRow } from './rows';

export { runImport } from './runner';
export type { RunImportInput, RunImportOutcome } from './runner';

export type {
  CsvError,
  ImportName,
  ImportReason,
  ImportReport,
  ImportStatus,
  ReportRow,
  RowIssue,
} from './types';

/**
 * Публичный интерфейс локального импорта реестра (TSK-003).
 */

export { applyImportPlan, readImportPlan } from './apply';
export type { ApplyInput, ApplyOutcome } from './apply';

export {
  cardDateKey,
  cardMatchKey,
  cardNameKey,
  classifyRows,
  rowDateKey,
  rowMatchKey,
} from './classify';
export type { ClassifiedRow } from './classify';

export { parseRegistryCsv } from './csv';
export type { CsvRow, CsvParseResult } from './csv';

export { planRowId, sha256Hex } from './fingerprint';

export { nameKey, normalizeNamePart, splitFullName } from './normalize';

export { buildImportPlan } from './plan';
export type { PlanInput, PlanOutcome } from './plan';

export { buildApplyReport, buildPlanReport, formatReport, reasonLabel, statusLabel } from './report';

export { evaluateRow } from './rows';
export type { EvaluatedRow } from './rows';

export { createD1ImportStore } from './store';
export type { ImportCardInsert, ImportCardUpdate, ImportStore } from './store';

export { PLAN_FORMAT, PLAN_VERSION } from './types';
export type {
  ApplyFailure,
  ApplyReason,
  ApplyStatus,
  CsvError,
  ImportName,
  ImportPlan,
  ImportReport,
  ImportTarget,
  PlanRow,
  PlanUpdate,
  ReportReason,
  ReportRow,
  ReportStatus,
  RowIssue,
  RowReason,
  RowStatus,
} from './types';

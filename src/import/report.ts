import type {
  ImportPlan,
  ImportReport,
  ReportReason,
  ReportRow,
  ReportStatus,
} from './types';

/**
 * Отчёт импорта: только номера строк, статусы, причины и внутренние ID
 * карточек. ФИО и даты из входа в отчёт и журнал не попадают.
 */

const PLAN_STATUS_ORDER: readonly ReportStatus[] = [
  'create',
  'existing',
  'duplicate',
  'needs_decision',
  'error',
];

const APPLY_STATUS_ORDER: readonly ReportStatus[] = [
  'created',
  'updated',
  'existing',
  'duplicate',
  'already_applied',
  'pending_decision',
  'error',
];

const STATUS_LABELS: Record<ReportStatus, string> = {
  create: 'к созданию',
  existing: 'без изменений',
  duplicate: 'дубль в файле',
  needs_decision: 'требует решения',
  error: 'ошибка',
  created: 'создано',
  updated: 'обновлено',
  already_applied: 'уже выполнено планом',
  pending_decision: 'ожидает решения',
};

const REASON_LABELS: Record<ReportReason, string> = {
  new_card: 'новый ключ',
  card_exists: 'карточка с таким ключом уже есть',
  duplicate_in_file: 'повтор ключа в файле',
  name_without_date: 'нет даты: нужно решение оператора',
  name_matches_dated_card: 'ФИО совпадает с карточкой с датой: нужно решение',
  name_matches_undated_card: 'ФИО совпадает с карточкой без даты: нужно решение',
  name_conflict_in_file: 'в файле есть строка с тем же ФИО и датой: нужно решение',
  columns: 'ожидаются две колонки',
  name_parts: 'ФИО должно состоять из двух или трёх частей',
  name_too_long: 'часть ФИО длиннее допустимого',
  date_format: 'дата не в формате ДД.ММ',
  date_invalid: 'невозможная дата',
  already_applied: 'строка уже выполнена этим планом',
  card_updated: 'карточка обновлена по плану',
  card_missing: 'карточка не найдена',
  card_archived: 'карточка в архиве, нужна явная актуализация',
  version_conflict: 'версия карточки изменилась, план нужно пересмотреть',
  key_conflict: 'ключ строки занят другой карточкой',
  write_missed: 'запись не выполнена',
  row_missing: 'строка отсутствует во входном файле',
  row_id_mismatch: 'ID строки плана не совпадает с ожидаемым',
  update_target_invalid: 'некорректная цель обновления',
  duplicate_update_target: 'повторная цель обновления',
};

export function reasonLabel(reason: ReportReason): string {
  return REASON_LABELS[reason] ?? reason;
}

export function statusLabel(status: ReportStatus): string {
  return STATUS_LABELS[status] ?? status;
}

function countRows(
  rows: readonly ReportRow[],
  order: readonly ReportStatus[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of order) {
    counts[status] = 0;
  }
  for (const row of rows) {
    counts[row.status] = (counts[row.status] ?? 0) + 1;
  }
  return counts;
}

function isBlocking(row: ReportRow): boolean {
  return row.status === 'error' || row.status === 'pending_decision';
}

export function buildPlanReport(plan: ImportPlan): ImportReport {
  const rows: ReportRow[] = plan.rows.map((row) => {
    const reportRow: ReportRow = {
      line: row.line,
      status: row.status,
      reason: row.reason,
    };
    if (row.cardId !== undefined && row.cardId !== null) {
      reportRow.cardId = row.cardId;
    }
    return reportRow;
  });
  return {
    command: 'plan',
    input: plan.input,
    target: plan.target,
    rows,
    counts: countRows(rows, PLAN_STATUS_ORDER),
    blocked: rows.some(isBlocking),
  };
}

export function buildApplyReport(plan: ImportPlan, rows: ReportRow[]): ImportReport {
  return {
    command: 'apply',
    input: plan.input,
    target: plan.target,
    rows,
    counts: countRows(rows, APPLY_STATUS_ORDER),
    blocked: rows.some(isBlocking),
  };
}

/** Текстовый отчёт для оператора: строки файла и понятные причины. */
export function formatReport(report: ImportReport): string {
  const order = report.command === 'plan' ? PLAN_STATUS_ORDER : APPLY_STATUS_ORDER;
  const lines: string[] = [];
  lines.push(
    report.command === 'plan'
      ? 'Импорт реестра: план (dry-run, запись в базу не выполняется)'
      : 'Импорт реестра: применение плана',
  );
  lines.push(`Файл: ${report.input.name}`);
  lines.push(`SHA-256 входа: ${report.input.sha256}`);
  lines.push(`База: ${report.target.database}`);
  lines.push(`Состояние D1: ${report.target.persistTo}`);
  lines.push(`Всего строк: ${report.rows.length}`);
  for (const status of order) {
    lines.push(`  ${statusLabel(status)}: ${report.counts[status] ?? 0}`);
  }
  if (report.rows.length > 0) {
    lines.push('Строки:');
  }
  for (const row of report.rows) {
    const card = row.cardId === undefined || row.cardId === null ? '' : `, карточка ${row.cardId}`;
    lines.push(
      `  строка ${row.line}: ${statusLabel(row.status)} — ${reasonLabel(row.reason)}${card}`,
    );
  }
  if (report.command === 'apply') {
    lines.push(
      report.blocked
        ? 'Есть блокирующие строки: устраните их и пересоберите план.'
        : 'Блокирующих строк нет.',
    );
  }
  return lines.join('\n');
}

import type { ImportReason, ImportReport, ImportStatus, ReportRow } from './types';

/**
 * Отчёт импорта: только номера строк, статусы и причины.
 * ФИО и даты из входа в вывод не попадают.
 */

const STATUS_ORDER: readonly ImportStatus[] = [
  'create',
  'created',
  'skip',
  'duplicate',
  'error',
];

const REASON_LABELS: Record<ImportReason, string> = {
  new_card: 'новая карточка',
  already_in_registry: 'карточка с таким ключом уже есть в реестре',
  duplicate_in_file: 'повтор ключа в файле',
  undated_name_match: 'ФИО уже есть в реестре, дата во входе не указана',
  dated_name_without_date: 'ФИО уже есть в реестре без даты',
  file_has_dated_row: 'в файле есть строка того же ФИО с датой — она имеет приоритет',
  save_failed: 'не удалось сохранить карточку',
  columns: 'ожидаются две колонки',
  name_parts: 'ФИО должно состоять из двух или трёх частей',
  name_too_long: 'часть ФИО длиннее допустимого',
  date_format: 'дата не в формате ДД.ММ',
  date_invalid: 'невозможная дата',
};

export function reasonLabel(reason: ImportReason): string {
  return REASON_LABELS[reason] ?? reason;
}

function statusLabel(status: ImportStatus, applied: boolean): string {
  switch (status) {
    case 'create':
      return applied ? 'не добавлено' : 'будет добавлено';
    case 'created':
      return 'добавлено';
    case 'skip':
      return 'пропущено';
    case 'duplicate':
      return 'дубль в файле';
    case 'error':
      return 'ошибка';
  }
}

function countRows(rows: readonly ReportRow[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of STATUS_ORDER) {
    counts[status] = 0;
  }
  for (const row of rows) {
    counts[row.status] = (counts[row.status] ?? 0) + 1;
  }
  return counts;
}

export function buildReport(applied: boolean, rows: ReportRow[]): ImportReport {
  return {
    applied,
    rows,
    counts: countRows(rows),
    hasErrors: rows.some((row) => row.status === 'error'),
  };
}

/** Текстовый отчёт для оператора: сначала счётчики, затем строки. */
export function formatReport(
  report: ImportReport,
  meta: { inputName: string; persistTo: string },
): string {
  const lines: string[] = [];
  lines.push(
    report.applied
      ? 'Импорт реестра: добавление новых карточек'
      : 'Импорт реестра: проверка без записи (dry-run)',
  );
  lines.push(`Файл: ${meta.inputName}`);
  lines.push(`Состояние D1: ${meta.persistTo}`);
  lines.push(`Всего строк: ${report.rows.length}`);
  for (const status of STATUS_ORDER) {
    if (status === 'create' && report.applied) {
      continue;
    }
    if (status === 'created' && !report.applied) {
      continue;
    }
    lines.push(`  ${statusLabel(status, report.applied)}: ${report.counts[status] ?? 0}`);
  }
  if (report.rows.length > 0) {
    lines.push('Строки:');
  }
  for (const row of report.rows) {
    lines.push(
      `  строка ${row.line}: ${statusLabel(row.status, report.applied)} — ${reasonLabel(row.reason)}`,
    );
  }
  if (report.hasErrors) {
    lines.push('Есть строки с ошибками: исправьте их и запустите файл снова.');
  }
  return lines.join('\n');
}

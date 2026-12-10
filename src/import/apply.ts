import type { ImportCardRow } from '../db/athlete-import';
import {
  cardMatchKey,
  classifyRows,
  rowMatchKey,
  type ClassifiedRow,
} from './classify';
import { parseRegistryCsv } from './csv';
import { planRowId } from './fingerprint';
import { evaluateRow, type EvaluatedRow } from './rows';
import type { ImportStore } from './store';
import {
  PLAN_FORMAT,
  PLAN_VERSION,
  type ApplyFailure,
  type ImportPlan,
  type ImportTarget,
  type PlanRow,
  type PlanUpdate,
  type ReportReason,
  type ReportRow,
  type RowReason,
  type RowStatus,
} from './types';

/**
 * Применение подтверждённого плана к тому же локальному состоянию.
 *
 * Проверяется формат плана, контрольная сумма входа и выбранная база.
 * Строки плана перепроверяются на актуальных данных: выполненные создания
 * распознаются по стабильному ID, появившиеся совпадения пропускаются,
 * новые спорные ситуации требуют пересмотра плана. Фото, внешний ID
 * и активность импорт не изменяет.
 */

export type ApplyOutcome =
  | { ok: true; plan: ImportPlan; rows: ReportRow[] }
  | { ok: false; error: ApplyFailure };

export interface ApplyInput {
  plan: unknown;
  csvText: string;
  inputSha256: string;
  target: ImportTarget;
  now: string;
}

const ROW_STATUSES: readonly RowStatus[] = [
  'create',
  'existing',
  'duplicate',
  'needs_decision',
  'error',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPlanRow(value: unknown): PlanRow | null {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.line !== 'number' || !Number.isInteger(value.line) || value.line < 1) {
    return null;
  }
  if (typeof value.status !== 'string' || !ROW_STATUSES.includes(value.status as RowStatus)) {
    return null;
  }
  if (typeof value.reason !== 'string') {
    return null;
  }
  const row: PlanRow = {
    line: value.line,
    status: value.status as RowStatus,
    reason: value.reason as RowReason,
  };
  if (value.rowId !== undefined) {
    if (typeof value.rowId !== 'string') {
      return null;
    }
    row.rowId = value.rowId;
  }
  if (value.cardId !== undefined) {
    if (value.cardId !== null && typeof value.cardId !== 'string') {
      return null;
    }
    row.cardId = value.cardId;
  }
  return row;
}

function readPlanUpdate(value: unknown): PlanUpdate | null {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.line !== 'number' || !Number.isInteger(value.line)) {
    return null;
  }
  if (typeof value.athleteId !== 'string' || value.athleteId.trim() === '') {
    return null;
  }
  if (
    typeof value.expectedVersion !== 'number' ||
    !Number.isInteger(value.expectedVersion) ||
    value.expectedVersion < 1
  ) {
    return null;
  }
  return {
    line: value.line,
    athleteId: value.athleteId,
    expectedVersion: value.expectedVersion,
  };
}

/** Строгая проверка формы плана: чужие или повреждённые файлы не применяются. */
export function readImportPlan(value: unknown): ImportPlan | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.format !== PLAN_FORMAT || value.version !== PLAN_VERSION) {
    return null;
  }
  if (typeof value.createdAt !== 'string') {
    return null;
  }
  const input = value.input;
  if (
    !isRecord(input) ||
    typeof input.name !== 'string' ||
    typeof input.sha256 !== 'string'
  ) {
    return null;
  }
  const target = value.target;
  if (
    !isRecord(target) ||
    typeof target.database !== 'string' ||
    typeof target.persistTo !== 'string'
  ) {
    return null;
  }
  if (!Array.isArray(value.rows)) {
    return null;
  }
  const rows: PlanRow[] = [];
  const lines = new Set<number>();
  for (const raw of value.rows) {
    const row = readPlanRow(raw);
    if (row === null || lines.has(row.line)) {
      return null;
    }
    lines.add(row.line);
    rows.push(row);
  }
  const decisions: Record<string, 'create'> = {};
  if (value.decisions !== undefined) {
    if (!isRecord(value.decisions)) {
      return null;
    }
    for (const [line, decision] of Object.entries(value.decisions)) {
      if (decision !== 'create') {
        return null;
      }
      decisions[line] = 'create';
    }
  }
  const updates: PlanUpdate[] = [];
  if (value.updates !== undefined) {
    if (!Array.isArray(value.updates)) {
      return null;
    }
    for (const raw of value.updates) {
      const update = readPlanUpdate(raw);
      if (update === null) {
        return null;
      }
      updates.push(update);
    }
  }
  return {
    format: PLAN_FORMAT,
    version: PLAN_VERSION,
    createdAt: value.createdAt,
    input: { name: input.name, sha256: input.sha256 },
    target: { database: target.database, persistTo: target.persistTo },
    rows,
    decisions,
    updates,
  };
}

function errorRow(line: number, reason: ReportReason): ReportRow {
  return { line, status: 'error', reason };
}

function findCardById(cards: readonly ImportCardRow[], id: string): ImportCardRow | undefined {
  return cards.find((card) => card.id === id);
}

function writeMissReason(card: ImportCardRow | null, expectedVersion: number): ReportReason {
  if (card === null) {
    return 'card_missing';
  }
  if (card.is_active !== 1) {
    return 'card_archived';
  }
  if (card.version !== expectedVersion) {
    return 'version_conflict';
  }
  return 'write_missed';
}

export async function applyImportPlan(
  store: ImportStore,
  input: ApplyInput,
): Promise<ApplyOutcome> {
  const plan = readImportPlan(input.plan);
  if (plan === null) {
    return { ok: false, error: 'plan_invalid' };
  }
  if (plan.input.sha256 !== input.inputSha256) {
    return { ok: false, error: 'input_mismatch' };
  }
  if (
    plan.target.database !== input.target.database ||
    plan.target.persistTo !== input.target.persistTo
  ) {
    return { ok: false, error: 'target_mismatch' };
  }

  const parsed = parseRegistryCsv(input.csvText);
  if (!parsed.ok) {
    return { ok: false, error: 'plan_invalid' };
  }

  const rowsByLine = new Map<number, EvaluatedRow>();
  for (const raw of parsed.rows) {
    const evaluated = evaluateRow(raw);
    rowsByLine.set(evaluated.line, evaluated);
  }

  const cards: ImportCardRow[] = [...(await store.listCards())];
  const classification = classifyRows(
    parsed.rows.map((raw) => evaluateRow(raw)),
    cards,
  );
  const classifiedByLine = new Map<number, ClassifiedRow>(
    classification.map((item) => [item.line, item]),
  );

  const result: ReportRow[] = [];
  // Явная актуализация строки заменяет автоматическое действие по этой строке.
  const updateLines = new Set(plan.updates.map((update) => update.line));

  for (const planRow of plan.rows) {
    if (updateLines.has(planRow.line)) {
      continue;
    }
    const evaluated = rowsByLine.get(planRow.line);
    if (evaluated === undefined) {
      result.push(errorRow(planRow.line, 'row_missing'));
      continue;
    }
    if (!evaluated.ok) {
      result.push(errorRow(planRow.line, evaluated.issue));
      continue;
    }
    if (planRow.status === 'error') {
      result.push(errorRow(planRow.line, planRow.reason));
      continue;
    }
    if (planRow.status === 'duplicate') {
      result.push({
        line: planRow.line,
        status: 'duplicate',
        reason: 'duplicate_in_file',
      });
      continue;
    }
    if (planRow.status === 'existing') {
      result.push({
        line: planRow.line,
        status: 'existing',
        reason: 'card_exists',
        cardId: planRow.cardId ?? classifiedByLine.get(planRow.line)?.cardId ?? null,
      });
      continue;
    }

    const approved = plan.decisions[String(planRow.line)] === 'create';
    if (planRow.status === 'needs_decision' && !approved) {
      result.push({
        line: planRow.line,
        status: 'pending_decision',
        reason: planRow.reason,
      });
      continue;
    }

    const expectedRowId = await planRowId(plan.input.sha256, planRow.line);
    if (planRow.rowId !== expectedRowId) {
      result.push(errorRow(planRow.line, 'row_id_mismatch'));
      continue;
    }
    if (findCardById(cards, expectedRowId) !== undefined) {
      result.push({
        line: planRow.line,
        status: 'already_applied',
        reason: 'already_applied',
        cardId: expectedRowId,
      });
      continue;
    }

    const current = classifiedByLine.get(planRow.line);
    if (current !== undefined && current.status === 'existing') {
      result.push({
        line: planRow.line,
        status: 'existing',
        reason: 'card_exists',
        cardId: current.cardId,
      });
      continue;
    }
    if (current !== undefined && current.status === 'error') {
      result.push(errorRow(planRow.line, current.reason));
      continue;
    }
    if (current !== undefined && current.status === 'duplicate') {
      result.push({
        line: planRow.line,
        status: 'duplicate',
        reason: 'duplicate_in_file',
      });
      continue;
    }
    if (current !== undefined && current.status === 'needs_decision') {
      // Подтверждение действует только на ситуацию, которую видел оператор.
      if (!approved || current.reason !== planRow.reason) {
        result.push({
          line: planRow.line,
          status: 'pending_decision',
          reason: current.reason,
        });
        continue;
      }
    }

    const inserted = await store.insertCard({
      id: expectedRowId,
      firstName: evaluated.name.firstName,
      lastName: evaluated.name.lastName,
      middleName: evaluated.name.middleName,
      birthDay: evaluated.day,
      birthMonth: evaluated.month,
      now: input.now,
    });
    if (!inserted) {
      const raced = await store.readCard(expectedRowId);
      if (raced !== null) {
        cards.push(raced);
        result.push({
          line: planRow.line,
          status: 'already_applied',
          reason: 'already_applied',
          cardId: expectedRowId,
        });
      } else {
        result.push(errorRow(planRow.line, 'write_missed'));
      }
      continue;
    }

    const created = await store.readCard(expectedRowId);
    if (created !== null) {
      cards.push(created);
    }
    result.push({
      line: planRow.line,
      status: 'created',
      reason: 'new_card',
      cardId: expectedRowId,
    });
  }

  const updateTargets = new Set<string>();
  for (const update of plan.updates) {
    const planRow = plan.rows.find((row) => row.line === update.line);
    const evaluated = rowsByLine.get(update.line);
    if (
      planRow === undefined ||
      evaluated === undefined ||
      !evaluated.ok ||
      planRow.status === 'error' ||
      planRow.status === 'duplicate'
    ) {
      result.push(errorRow(update.line, 'update_target_invalid'));
      continue;
    }
    if (updateTargets.has(update.athleteId)) {
      result.push(errorRow(update.line, 'duplicate_update_target'));
      continue;
    }
    updateTargets.add(update.athleteId);

    const card = await store.readCard(update.athleteId);
    if (card === null) {
      result.push(errorRow(update.line, 'card_missing'));
      continue;
    }
    if (card.is_active !== 1) {
      result.push(errorRow(update.line, 'card_archived'));
      continue;
    }
    if (card.version !== update.expectedVersion) {
      result.push(errorRow(update.line, 'version_conflict'));
      continue;
    }

    const key = rowMatchKey(evaluated);
    const collision = cards.find(
      (other) => other.id !== card.id && cardMatchKey(other) === key,
    );
    if (collision !== undefined) {
      result.push(errorRow(update.line, 'key_conflict'));
      continue;
    }

    const changes = await store.updateCard({
      id: update.athleteId,
      expectedVersion: update.expectedVersion,
      firstName: evaluated.name.firstName,
      lastName: evaluated.name.lastName,
      middleName: evaluated.name.middleName,
      birthDay: evaluated.day,
      birthMonth: evaluated.month,
      now: input.now,
    });
    if (changes !== 1) {
      const after = await store.readCard(update.athleteId);
      result.push(errorRow(update.line, writeMissReason(after, update.expectedVersion)));
      continue;
    }

    const updated = await store.readCard(update.athleteId);
    if (updated !== null) {
      const index = cards.findIndex((other) => other.id === updated.id);
      if (index >= 0) {
        cards[index] = updated;
      } else {
        cards.push(updated);
      }
    }
    result.push({
      line: update.line,
      status: 'updated',
      reason: 'card_updated',
      cardId: update.athleteId,
    });
  }

  return { ok: true, plan, rows: result };
}

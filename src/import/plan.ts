import type { ImportCardRow } from '../db/athlete-import';
import { classifyRows } from './classify';
import { parseRegistryCsv } from './csv';
import { planRowId } from './fingerprint';
import { evaluateRow } from './rows';
import {
  PLAN_FORMAT,
  PLAN_VERSION,
  type CsvError,
  type ImportPlan,
  type ImportTarget,
  type PlanRow,
} from './types';

/**
 * Предварительный план: читает CSV и снимок локальной базы, но ничего
 * не записывает. Стабильный ID создания выводится из контрольной суммы
 * входа и номера строки. Подтверждения и явные правки пусты: их вносит
 * оператор перед отдельной командой применения.
 */

export interface PlanInput {
  csvText: string;
  cards: readonly ImportCardRow[];
  inputName: string;
  inputSha256: string;
  target: ImportTarget;
  now: string;
}

export type PlanOutcome =
  | { ok: true; plan: ImportPlan }
  | { ok: false; error: CsvError };

export async function buildImportPlan(input: PlanInput): Promise<PlanOutcome> {
  const parsed = parseRegistryCsv(input.csvText);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  const classified = classifyRows(parsed.rows.map(evaluateRow), input.cards);
  const rows: PlanRow[] = [];
  for (const item of classified) {
    const row: PlanRow = { line: item.line, status: item.status, reason: item.reason };
    if (item.cardId !== null) {
      row.cardId = item.cardId;
    }
    // ID нужен и строке, которую оператор может подтвердить решением о создании.
    if (item.status === 'create' || item.status === 'needs_decision') {
      row.rowId = await planRowId(input.inputSha256, item.line);
    }
    rows.push(row);
  }

  return {
    ok: true,
    plan: {
      format: PLAN_FORMAT,
      version: PLAN_VERSION,
      createdAt: input.now,
      input: { name: input.inputName, sha256: input.inputSha256 },
      target: input.target,
      rows,
      decisions: {},
      updates: [],
    },
  };
}

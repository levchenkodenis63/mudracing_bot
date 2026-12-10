import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Athlete, CreateAthleteInput } from '../src/athletes';
import { archiveAthlete, createAthlete } from '../src/athletes';
import {
  buildImportPlan,
  createD1ImportStore,
  sha256Hex,
  type ImportPlan,
} from '../src/import';
import {
  DUPLICATE_KEY_CSV,
  ISSUES_CSV,
  NAMESAKE_CSV,
  SAMPLE_CSV,
  UNDATED_CONFLICT_CSV,
  UNDATED_DUPLICATE_CSV,
} from './fixtures/import/data';

/**
 * K2, K3, K4. План импорта на локальной D1: чистый dry-run, совпадения,
 * архив, дубли внутри файла, отсутствие и ошибки даты.
 * Данные синтетические; сеть не используется.
 */

const NOW = '2026-12-10T09:00:00.000Z';
const TARGET = { database: 'synthetic-local', persistTo: '/tmp/synthetic-d1-state' };

async function planFor(csv: string): Promise<ImportPlan> {
  const store = createD1ImportStore(env.DB);
  const outcome = await buildImportPlan({
    csvText: csv,
    cards: await store.listCards(),
    inputName: 'synthetic.csv',
    inputSha256: await sha256Hex(csv),
    target: TARGET,
    now: NOW,
  });
  if (!outcome.ok) {
    throw new Error(`не удалось построить план: ${outcome.error}`);
  }
  return outcome.plan;
}

async function seed(input: CreateAthleteInput): Promise<Athlete> {
  const result = await createAthlete(env.DB, input);
  if (!result.ok) {
    throw new Error(`не удалось создать синтетическую карточку: ${JSON.stringify(result.error)}`);
  }
  return result.athlete;
}

async function archive(card: Athlete): Promise<Athlete> {
  const result = await archiveAthlete(env.DB, {
    id: card.id,
    expectedVersion: card.version,
    now: NOW,
  });
  if (!result.ok) {
    throw new Error(`не удалось архивировать карточку: ${JSON.stringify(result.error)}`);
  }
  return result.athlete;
}

async function countCards(): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS total FROM athletes').first<{
    total: number;
  }>();
  return row?.total ?? 0;
}

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM athletes').run();
});

describe('K1/K2. Первый план на чистой базе', () => {
  it('планирует три создания и не пишет в реестр', async () => {
    const plan = await planFor(SAMPLE_CSV);

    expect(plan.rows).toHaveLength(3);
    expect(plan.rows.map((row) => row.status)).toEqual(['create', 'create', 'create']);
    expect(plan.rows.map((row) => row.line)).toEqual([2, 3, 4]);
    for (const row of plan.rows) {
      expect(row.rowId).toMatch(/^imp_[0-9a-f]{32}$/);
    }
    expect(new Set(plan.rows.map((row) => row.rowId)).size).toBe(3);
    expect(plan.decisions).toEqual({});
    expect(plan.updates).toEqual([]);
    expect(await countCards()).toBe(0);
  });

  it('даёт одинаковые ID строк при повторном плане того же файла', async () => {
    const first = await planFor(SAMPLE_CSV);
    const second = await planFor(SAMPLE_CSV);
    expect(second.rows.map((row) => row.rowId)).toEqual(first.rows.map((row) => row.rowId));
  });

  it('не включает ФИО и даты в план', async () => {
    const plan = await planFor(SAMPLE_CSV);
    const serialized = JSON.stringify(plan);
    expect(serialized).not.toContain('Тестов');
    expect(serialized).not.toContain('Примерова');
    expect(serialized).not.toContain('01.01');
    expect(serialized).not.toContain('29.02');
  });
});

describe('K3. Дубли и тёзки внутри файла', () => {
  it('обрабатывает первую валидную строку ключа, остальные помечает дублями', async () => {
    const plan = await planFor(DUPLICATE_KEY_CSV);
    expect(plan.rows.map((row) => row.status)).toEqual(['create', 'duplicate']);
    expect(plan.rows[1]?.reason).toBe('duplicate_in_file');
    expect(plan.rows[0]?.rowId).toBeDefined();
    expect(plan.rows[1]?.rowId).toBeUndefined();
  });

  it('различает тёзок с разным днём или месяцем', async () => {
    const plan = await planFor(NAMESAKE_CSV);
    expect(plan.rows.map((row) => row.status)).toEqual(['create', 'create']);
    expect(await countCards()).toBe(0);
  });

  it('отмечает ошибки строк и не мешает корректным строкам', async () => {
    const plan = await planFor(ISSUES_CSV);
    const byLine = new Map(plan.rows.map((row) => [row.line, row]));

    expect(byLine.get(2)).toMatchObject({ status: 'error', reason: 'date_format' });
    expect(byLine.get(3)).toMatchObject({ status: 'error', reason: 'date_invalid' });
    expect(byLine.get(4)).toMatchObject({ status: 'error', reason: 'name_parts' });
    expect(byLine.get(5)).toMatchObject({ status: 'error', reason: 'columns' });
    expect(byLine.get(6)).toMatchObject({
      status: 'needs_decision',
      reason: 'name_without_date',
    });
    expect(byLine.get(7)).toMatchObject({ status: 'create', reason: 'new_card' });
    expect(byLine.get(8)).toMatchObject({ status: 'error', reason: 'name_too_long' });
    expect(byLine.get(9)).toMatchObject({ status: 'error', reason: 'date_format' });
    expect(await countCards()).toBe(0);
  });

  it('без даты требует решения, повтор без даты — дубль', async () => {
    const plan = await planFor(UNDATED_DUPLICATE_CSV);
    expect(plan.rows.map((row) => row.status)).toEqual(['needs_decision', 'duplicate']);
    expect(plan.rows[0]?.reason).toBe('name_without_date');
    expect(plan.rows[1]?.reason).toBe('duplicate_in_file');
  });

  it('помечает строку без даты конкурирующей со строкой того же ФИО с датой', async () => {
    const plan = await planFor(UNDATED_CONFLICT_CSV);
    const byLine = new Map(plan.rows.map((row) => [row.line, row]));
    expect(byLine.get(2)).toMatchObject({
      status: 'needs_decision',
      reason: 'name_conflict_in_file',
    });
    expect(byLine.get(3)).toMatchObject({ status: 'create', reason: 'new_card' });
  });
});

describe('K2/K4. Совпадения с активными и архивными карточками', () => {
  it('находит карточку по ФИО и дате и не меняет её', async () => {
    const card = await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
      birthDate: '01.01',
    });
    await env.DB.prepare('UPDATE athletes SET photo_file_id = ? WHERE id = ?')
      .bind('synthetic-photo-id', card.id)
      .run();

    const plan = await planFor(SAMPLE_CSV);
    expect(plan.rows[0]).toMatchObject({
      status: 'existing',
      reason: 'card_exists',
      cardId: card.id,
      line: 2,
    });
    expect(plan.rows[1]?.status).toBe('create');
    expect(plan.rows[2]?.status).toBe('create');

    const row = await env.DB.prepare(
      'SELECT photo_file_id, version, is_active FROM athletes WHERE id = ?',
    )
      .bind(card.id)
      .first<{ photo_file_id: string | null; version: number; is_active: number }>();
    expect(row).toEqual({ photo_file_id: 'synthetic-photo-id', version: 1, is_active: 1 });
  });

  it('учитывает архивную карточку как совпадение', async () => {
    const card = await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
      birthDate: '01.01',
    });
    const archived = await archive(card);

    const plan = await planFor(SAMPLE_CSV);
    expect(plan.rows[0]).toMatchObject({
      status: 'existing',
      reason: 'card_exists',
      cardId: archived.id,
    });
  });

  it('сопоставляет ФИО без учёта регистра, пробелов и формы Unicode', async () => {
    const composed = await seed({
      firstName: 'Тест',
      lastName: 'Йогов',
      middleName: 'Тестович',
      birthDate: '01.01',
    });
    // Разложенная форма «й» (и + краткая) нормализуется NFKC к составной.
    const decomposed = '\u0438\u0306огов';
    const csv = ['Ф.И.О.,Дата', `  ${decomposed}   ТЕСТ  тестович ,01.01`, ''].join('\n');
    const plan = await planFor(csv);
    expect(plan.rows[0]).toMatchObject({ status: 'existing', cardId: composed.id });
  });

  it('различает «е» и «ё» как разные части ФИО', async () => {
    await seed({ firstName: 'Пётр', lastName: 'Пёстров', birthDate: '01.01' });
    const csv = ['Ф.И.О.,Дата', 'Пестров Петр,01.01', ''].join('\n');
    const plan = await planFor(csv);
    expect(plan.rows[0]?.status).toBe('create');
  });

  it('различает карточку без даты и строку с датой', async () => {
    const undated = await seed({ firstName: 'Тест', lastName: 'Тестов', middleName: 'Тестович' });
    const plan = await planFor(SAMPLE_CSV);
    expect(plan.rows[0]).toMatchObject({
      status: 'needs_decision',
      reason: 'name_matches_undated_card',
      cardId: undated.id,
    });
  });

  it('считает карточку без даты совпадением для строки без даты', async () => {
    const undated = await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
    });
    const csv = ['Ф.И.О.,Дата', 'Тестов Тест Тестович,', ''].join('\n');
    const plan = await planFor(csv);
    expect(plan.rows[0]).toMatchObject({
      status: 'existing',
      reason: 'card_exists',
      cardId: undated.id,
    });
  });

  it('для строки без даты при карточке с датой требует решения', async () => {
    const dated = await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
      birthDate: '05.02',
    });
    const csv = ['Ф.И.О.,Дата', 'Тестов Тест Тестович,', ''].join('\n');
    const plan = await planFor(csv);
    expect(plan.rows[0]).toMatchObject({
      status: 'needs_decision',
      reason: 'name_matches_dated_card',
      cardId: dated.id,
    });
  });
});

import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Athlete, CreateAthleteInput } from '../src/athletes';
import { archiveAthlete, createAthlete, getAthlete, updateAthlete } from '../src/athletes';
import {
  applyImportPlan,
  buildImportPlan,
  createD1ImportStore,
  sha256Hex,
  type ImportPlan,
  type ImportTarget,
} from '../src/import';
import { SAMPLE_CSV, UPDATE_CSV } from './fixtures/import/data';

/**
 * K2–K5. Применение плана на локальной D1: явная команда, сохранение фото
 * и архива, повтор после частичного применения, конфликт версии.
 * Данные синтетические; сеть не используется.
 */

const NOW = '2026-12-10T09:00:00.000Z';
const LATER = '2026-12-11T09:00:00.000Z';
const TARGET: ImportTarget = {
  database: 'synthetic-local',
  persistTo: '/tmp/synthetic-d1-state',
};

const UNDATED_CSV = ['Ф.И.О.,Дата', 'Тестов Тест Тестович,', ''].join('\n');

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

async function applyPlan(
  plan: ImportPlan,
  csv: string,
  options: { target?: ImportTarget; sha?: string } = {},
) {
  return applyImportPlan(createD1ImportStore(env.DB), {
    plan,
    csvText: csv,
    inputSha256: options.sha ?? (await sha256Hex(csv)),
    target: options.target ?? TARGET,
    now: LATER,
  });
}

async function seed(input: CreateAthleteInput): Promise<Athlete> {
  const result = await createAthlete(env.DB, input);
  if (!result.ok) {
    throw new Error(`не удалось создать карточку: ${JSON.stringify(result.error)}`);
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

async function setPhoto(id: string, fileId: string): Promise<void> {
  await env.DB.prepare('UPDATE athletes SET photo_file_id = ? WHERE id = ?')
    .bind(fileId, id)
    .run();
}

async function setExternalId(id: string, externalId: string): Promise<void> {
  await env.DB.prepare('UPDATE athletes SET external_id = ? WHERE id = ?')
    .bind(externalId, id)
    .run();
}

function rowIdAt(plan: ImportPlan, index: number): string {
  const id = plan.rows[index]?.rowId;
  if (id === undefined) {
    throw new Error('в плане нет ожидаемого ID строки');
  }
  return id;
}

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM athletes').run();
});

describe('K2. Первый импорт и повтор', () => {
  it('создаёт три карточки по образцу и не дублирует их повтором', async () => {
    const plan = await planFor(SAMPLE_CSV);
    const outcome = await applyPlan(plan, SAMPLE_CSV);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows.map((row) => row.status)).toEqual(['created', 'created', 'created']);
    expect(await countCards()).toBe(3);

    const first = await getAthlete(env.DB, rowIdAt(plan, 0));
    expect(first).toMatchObject({
      lastName: 'Тестов',
      firstName: 'Тест',
      middleName: 'Тестович',
      birthDay: 1,
      birthMonth: 1,
      externalId: null,
      photoFileId: null,
      isActive: true,
      version: 1,
    });
    const second = await getAthlete(env.DB, rowIdAt(plan, 1));
    expect(second).toMatchObject({ lastName: 'Примерова', firstName: 'Мария', middleName: null });
    expect(second?.birthDay).toBe(29);
    expect(second?.birthMonth).toBe(2);
    const third = await getAthlete(env.DB, rowIdAt(plan, 2));
    expect(third?.birthDay).toBe(3);
    expect(third?.birthMonth).toBe(4);

    const repeat = await applyPlan(plan, SAMPLE_CSV);
    expect(repeat.ok).toBe(true);
    if (!repeat.ok) {
      return;
    }
    expect(repeat.rows.map((row) => row.status)).toEqual([
      'already_applied',
      'already_applied',
      'already_applied',
    ]);
    expect(await countCards()).toBe(3);

    const freshPlan = await planFor(SAMPLE_CSV);
    expect(freshPlan.rows.map((row) => row.status)).toEqual(['existing', 'existing', 'existing']);
    const freshApply = await applyPlan(freshPlan, SAMPLE_CSV);
    expect(freshApply.ok).toBe(true);
    if (freshApply.ok) {
      expect(freshApply.rows.map((row) => row.status)).toEqual([
        'existing',
        'existing',
        'existing',
      ]);
    }
    expect(await countCards()).toBe(3);
  });

  it('пропускает карточку, появившуюся между планом и применением', async () => {
    const plan = await planFor(SAMPLE_CSV);
    const appeared = await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
      birthDate: '01.01',
    });

    const outcome = await applyPlan(plan, SAMPLE_CSV);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows.map((row) => row.status)).toEqual(['existing', 'created', 'created']);
    expect(outcome.rows[0]?.cardId).toBe(appeared.id);
    expect(await countCards()).toBe(3);
  });

  it('сохраняет фото, версию и активность совпавшей карточки', async () => {
    const card = await seed({ firstName: 'Мария', lastName: 'Примерова', birthDate: '29.02' });
    await setPhoto(card.id, 'synthetic-photo-id');

    const plan = await planFor(SAMPLE_CSV);
    const outcome = await applyPlan(plan, SAMPLE_CSV);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows[1]?.status).toBe('existing');

    const stored = await getAthlete(env.DB, card.id);
    expect(stored).toMatchObject({
      photoFileId: 'synthetic-photo-id',
      version: 1,
      isActive: true,
    });
  });

  it('сохраняет архивную карточку и её фото', async () => {
    const card = await seed({
      firstName: 'Олег',
      lastName: 'Образцов',
      middleName: 'Петрович',
      birthDate: '03.04',
    });
    await setPhoto(card.id, 'synthetic-archive-photo');
    const archived = await archive(card);

    const plan = await planFor(SAMPLE_CSV);
    const outcome = await applyPlan(plan, SAMPLE_CSV);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows[2]).toMatchObject({ status: 'existing', cardId: archived.id });

    const stored = await getAthlete(env.DB, archived.id);
    expect(stored).toMatchObject({
      photoFileId: 'synthetic-archive-photo',
      isActive: false,
      version: 2,
    });
  });
});

describe('K4. Защита плана и частичное применение', () => {
  it('продолжает частично выполненный план без перезаписи готовых строк', async () => {
    const plan = await planFor(SAMPLE_CSV);
    const first = await applyPlan(plan, SAMPLE_CSV);
    expect(first.ok).toBe(true);

    const thirdId = rowIdAt(plan, 2);
    await env.DB.prepare('DELETE FROM athletes WHERE id = ?').bind(thirdId).run();
    expect(await countCards()).toBe(2);

    const repeat = await applyPlan(plan, SAMPLE_CSV);
    expect(repeat.ok).toBe(true);
    if (!repeat.ok) {
      return;
    }
    expect(repeat.rows.map((row) => row.status)).toEqual([
      'already_applied',
      'already_applied',
      'created',
    ]);
    expect(await countCards()).toBe(3);
    expect(await getAthlete(env.DB, thirdId)).not.toBeNull();
  });

  it('требует совпадения контрольной суммы входа', async () => {
    const plan = await planFor(SAMPLE_CSV);
    const outcome = await applyPlan(plan, SAMPLE_CSV, {
      sha: await sha256Hex(`${SAMPLE_CSV} `),
    });
    expect(outcome).toEqual({ ok: false, error: 'input_mismatch' });
    expect(await countCards()).toBe(0);
  });

  it('требует той же локальной базы, что в плане', async () => {
    const plan = await planFor(SAMPLE_CSV);
    const outcome = await applyPlan(plan, SAMPLE_CSV, {
      target: { database: TARGET.database, persistTo: '/tmp/other-state' },
    });
    expect(outcome).toEqual({ ok: false, error: 'target_mismatch' });
    expect(await countCards()).toBe(0);
  });

  it('отклоняет повреждённый план и повтор номера строки', async () => {
    const plan = await planFor(SAMPLE_CSV);
    const brokenFormat = await applyPlan({ ...plan, format: 'other-plan' } as never, SAMPLE_CSV);
    expect(brokenFormat).toEqual({ ok: false, error: 'plan_invalid' });

    const repeated = {
      ...plan,
      rows: [plan.rows[0], plan.rows[0]],
    };
    const repeatedOutcome = await applyPlan(repeated as never, SAMPLE_CSV);
    expect(repeatedOutcome).toEqual({ ok: false, error: 'plan_invalid' });
    expect(await countCards()).toBe(0);
  });

  it('не трогает карточки, не упомянутые в плане', async () => {
    const unrelated = await seed({ firstName: 'Вне', lastName: 'Плана', birthDate: '07.07' });
    await setPhoto(unrelated.id, 'synthetic-unrelated-photo');
    const plan = await planFor(SAMPLE_CSV);
    await applyPlan(plan, SAMPLE_CSV);
    expect(await getAthlete(env.DB, unrelated.id)).toMatchObject({
      id: unrelated.id,
      photoFileId: 'synthetic-unrelated-photo',
      version: 1,
      isActive: true,
    });
    expect(await countCards()).toBe(4);
  });
});

describe('K3/K5. Решение по строке без даты', () => {
  it('без подтверждения не создаёт карточку и сообщает о решении', async () => {
    const plan = await planFor(UNDATED_CSV);
    expect(plan.rows[0]?.status).toBe('needs_decision');
    const outcome = await applyPlan(plan, UNDATED_CSV);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows[0]).toMatchObject({
      status: 'pending_decision',
      reason: 'name_without_date',
    });
    expect(await countCards()).toBe(0);
  });

  it('создаёт карточку без даты после подтверждения и не повторяет её', async () => {
    const plan = await planFor(UNDATED_CSV);
    plan.decisions['2'] = 'create';

    const outcome = await applyPlan(plan, UNDATED_CSV);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows.map((row) => row.status)).toEqual(['created']);
    const card = await getAthlete(env.DB, rowIdAt(plan, 0));
    expect(card?.birthDay).toBeNull();
    expect(card?.birthMonth).toBeNull();

    const repeat = await applyPlan(plan, UNDATED_CSV);
    expect(repeat.ok).toBe(true);
    if (repeat.ok) {
      expect(repeat.rows.map((row) => row.status)).toEqual(['already_applied']);
    }
    expect(await countCards()).toBe(1);
  });
});

describe('K4. Явная актуализация карточки', () => {
  it('обновляет только имя и дату по ожидаемой версии', async () => {
    const card = await seed({ firstName: 'Тест', lastName: 'Тестов', middleName: 'Тестович' });
    await setPhoto(card.id, 'synthetic-photo-id');
    await setExternalId(card.id, 'synthetic-external-id');

    const plan = await planFor(UPDATE_CSV);
    plan.updates.push({ line: 2, athleteId: card.id, expectedVersion: 1 });

    const outcome = await applyPlan(plan, UPDATE_CSV);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows).toEqual([
      { line: 2, status: 'updated', reason: 'card_updated', cardId: card.id },
    ]);
    expect(outcome.rows.some((row) => row.status === 'pending_decision')).toBe(false);

    const updated = await getAthlete(env.DB, card.id);
    expect(updated).toMatchObject({
      birthDay: 1,
      birthMonth: 1,
      version: 2,
      photoFileId: 'synthetic-photo-id',
      externalId: 'synthetic-external-id',
      isActive: true,
    });
  });

  it('блокирует правку при изменившейся версии', async () => {
    const card = await seed({ firstName: 'Тест', lastName: 'Тестов', middleName: 'Тестович' });
    const plan = await planFor(UPDATE_CSV);
    plan.updates.push({ line: 2, athleteId: card.id, expectedVersion: 1 });

    const bumped = await updateAthlete(env.DB, {
      id: card.id,
      expectedVersion: 1,
      firstName: 'Тест',
      now: NOW,
    });
    expect(bumped.ok).toBe(true);

    const outcome = await applyPlan(plan, UPDATE_CSV);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows).toEqual([{ line: 2, status: 'error', reason: 'version_conflict' }]);

    const stored = await getAthlete(env.DB, card.id);
    expect(stored).toMatchObject({ birthDay: null, birthMonth: null, version: 2 });
  });

  it('не обновляет архивную карточку', async () => {
    const card = await seed({ firstName: 'Тест', lastName: 'Тестов', middleName: 'Тестович' });
    const archived = await archive(card);
    const plan = await planFor(UPDATE_CSV);
    plan.updates.push({ line: 2, athleteId: archived.id, expectedVersion: archived.version });

    const outcome = await applyPlan(plan, UPDATE_CSV);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows).toEqual([{ line: 2, status: 'error', reason: 'card_archived' }]);
  });

  it('блокирует правку, если ключ занят другой карточкой', async () => {
    const first = await seed({ firstName: 'Один', lastName: 'Первый', birthDate: '01.01' });
    const second = await seed({ firstName: 'Два', lastName: 'Второй', birthDate: '02.02' });
    const csv = ['Ф.И.О.,Дата', 'Второй Два,02.02', ''].join('\n');
    const plan = await planFor(csv);
    plan.updates.push({ line: 2, athleteId: first.id, expectedVersion: 1 });

    const outcome = await applyPlan(plan, csv);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      return;
    }
    expect(outcome.rows).toEqual([{ line: 2, status: 'error', reason: 'key_conflict' }]);
    expect(await getAthlete(env.DB, second.id)).toMatchObject({ version: 1 });
    expect(await getAthlete(env.DB, first.id)).toMatchObject({
      lastName: 'Первый',
      birthDay: 1,
      birthMonth: 1,
    });
  });

  it('отклоняет неизвестную и повторную цель обновления', async () => {
    const card = await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
      birthDate: '01.01',
    });
    const plan = await planFor(UPDATE_CSV);
    plan.updates.push({ line: 99, athleteId: card.id, expectedVersion: 1 });
    const unknown = await applyPlan(plan, UPDATE_CSV);
    expect(unknown.ok).toBe(true);
    if (unknown.ok) {
      expect(unknown.rows.map((row) => [row.line, row.status, row.reason])).toEqual([
        [2, 'existing', 'card_exists'],
        [99, 'error', 'update_target_invalid'],
      ]);
    }

    plan.updates = [
      { line: 2, athleteId: card.id, expectedVersion: 1 },
      { line: 2, athleteId: card.id, expectedVersion: 1 },
    ];
    const repeated = await applyPlan(plan, UPDATE_CSV);
    expect(repeated.ok).toBe(true);
    if (repeated.ok) {
      expect(repeated.rows.map((row) => row.reason)).toEqual([
        'card_updated',
        'duplicate_update_target',
      ]);
    }
  });
});

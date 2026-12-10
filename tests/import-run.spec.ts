import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Athlete, CreateAthleteInput } from '../src/athletes';
import { archiveAthlete, createAthlete, getAthlete } from '../src/athletes';
import {
  buildReport,
  formatReport,
  runImport,
  type ImportStatus,
  type ReportRow,
} from '../src/import';
import {
  DUPLICATE_KEY_CSV,
  ISSUES_CSV,
  NAMESAKE_CSV,
  SAMPLE_CSV,
  UNDATED_CONFLICT_CSV,
  UNDATED_CSV,
  UNDATED_DUPLICATE_CSV,
} from './fixtures/import/data';

/**
 * K1–K5. Импорт на локальной D1: dry-run, добавление новых карточек,
 * повторный запуск, дубли и пустая дата. Данные синтетические.
 */

const NOW = '2026-12-10T09:00:00.000Z';

async function run(csv: string, apply = false): Promise<ReportRow[]> {
  const outcome = await runImport({ csvText: csv, db: env.DB, apply });
  if (!outcome.ok) {
    throw new Error(`не удалось выполнить импорт: ${outcome.error}`);
  }
  return outcome.rows;
}

function pairs(rows: ReportRow[]): Array<[number, ImportStatus, string]> {
  return rows.map((row) => [row.line, row.status, row.reason]);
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

interface CardView {
  last_name: string;
  first_name: string;
  middle_name: string | null;
  birth_day: number | null;
  birth_month: number | null;
  photo_file_id: string | null;
  is_active: number;
  version: number;
}

async function readAll(): Promise<CardView[]> {
  const result = await env.DB.prepare(
    `SELECT last_name, first_name, middle_name, birth_day, birth_month,
            photo_file_id, is_active, version
       FROM athletes
      ORDER BY last_name, first_name`,
  ).all<CardView>();
  return result.results ?? [];
}

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM athletes').run();
});

describe('K1/K2. Проверка и добавление образца', () => {
  it('dry-run показывает три новые карточки и ничего не пишет', async () => {
    const rows = await run(SAMPLE_CSV);
    expect(pairs(rows)).toEqual([
      [2, 'create', 'new_card'],
      [3, 'create', 'new_card'],
      [4, 'create', 'new_card'],
    ]);
    expect(await countCards()).toBe(0);
  });

  it('первый --apply создаёт три карточки, повторный — ноль', async () => {
    const first = await run(SAMPLE_CSV, true);
    expect(pairs(first)).toEqual([
      [2, 'created', 'new_card'],
      [3, 'created', 'new_card'],
      [4, 'created', 'new_card'],
    ]);
    expect(await countCards()).toBe(3);
    expect(await readAll()).toEqual([
      {
        last_name: 'Образцов',
        first_name: 'Олег',
        middle_name: 'Петрович',
        birth_day: 3,
        birth_month: 4,
        photo_file_id: null,
        is_active: 1,
        version: 1,
      },
      {
        last_name: 'Примерова',
        first_name: 'Мария',
        middle_name: null,
        birth_day: 29,
        birth_month: 2,
        photo_file_id: null,
        is_active: 1,
        version: 1,
      },
      {
        last_name: 'Тестов',
        first_name: 'Тест',
        middle_name: 'Тестович',
        birth_day: 1,
        birth_month: 1,
        photo_file_id: null,
        is_active: 1,
        version: 1,
      },
    ]);

    const repeat = await run(SAMPLE_CSV, true);
    expect(pairs(repeat)).toEqual([
      [2, 'skip', 'already_in_registry'],
      [3, 'skip', 'already_in_registry'],
      [4, 'skip', 'already_in_registry'],
    ]);
    expect(await countCards()).toBe(3);

    const dryRun = await run(SAMPLE_CSV);
    expect(pairs(dryRun)).toEqual([
      [2, 'skip', 'already_in_registry'],
      [3, 'skip', 'already_in_registry'],
      [4, 'skip', 'already_in_registry'],
    ]);
  });

  it('сохраняет существующие карточки, фото и архив при пропуске', async () => {
    const card = await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
      birthDate: '01.01',
    });
    await setPhoto(card.id, 'synthetic-photo-id');

    const rows = await run(SAMPLE_CSV, true);
    expect(pairs(rows)).toEqual([
      [2, 'skip', 'already_in_registry'],
      [3, 'created', 'new_card'],
      [4, 'created', 'new_card'],
    ]);
    expect(await countCards()).toBe(3);
    expect(await getAthlete(env.DB, card.id)).toMatchObject({
      photoFileId: 'synthetic-photo-id',
      version: 1,
      isActive: true,
    });
  });

  it('учитывает архивную карточку и не меняет её фото', async () => {
    const card = await seed({
      firstName: 'Олег',
      lastName: 'Образцов',
      middleName: 'Петрович',
      birthDate: '03.04',
    });
    await setPhoto(card.id, 'synthetic-archive-photo');
    const archived = await archive(card);

    const rows = await run(SAMPLE_CSV, true);
    expect(pairs(rows)).toEqual([
      [2, 'created', 'new_card'],
      [3, 'created', 'new_card'],
      [4, 'skip', 'already_in_registry'],
    ]);
    const stored = await getAthlete(env.DB, archived.id);
    expect(stored).toMatchObject({
      photoFileId: 'synthetic-archive-photo',
      isActive: false,
      version: 2,
    });
    expect(await countCards()).toBe(3);
  });

  it('не трогает карточки, которых нет во входе', async () => {
    const unrelated = await seed({ firstName: 'Вне', lastName: 'Импорта', birthDate: '07.07' });
    await setPhoto(unrelated.id, 'synthetic-unrelated-photo');
    await run(SAMPLE_CSV, true);
    expect(await getAthlete(env.DB, unrelated.id)).toMatchObject({
      photoFileId: 'synthetic-unrelated-photo',
      version: 1,
      isActive: true,
    });
    expect(await countCards()).toBe(4);
  });
});

describe('K3. Дубли, тёзки и пустая дата', () => {
  it('обрабатывает первую валидную строку ключа, остальные отмечает дублями', async () => {
    const rows = await run(DUPLICATE_KEY_CSV);
    expect(pairs(rows)).toEqual([
      [2, 'create', 'new_card'],
      [3, 'duplicate', 'duplicate_in_file'],
    ]);
    await run(DUPLICATE_KEY_CSV, true);
    expect(await countCards()).toBe(1);
  });

  it('помечает дублем вторую строку даже если первая уже есть в реестре', async () => {
    await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
      birthDate: '01.01',
    });
    const rows = await run(DUPLICATE_KEY_CSV);
    expect(pairs(rows)).toEqual([
      [2, 'skip', 'already_in_registry'],
      [3, 'duplicate', 'duplicate_in_file'],
    ]);
  });

  it('различает тёзок с разным днём или месяцем', async () => {
    const rows = await run(NAMESAKE_CSV);
    expect(pairs(rows)).toEqual([
      [2, 'create', 'new_card'],
      [3, 'create', 'new_card'],
    ]);
    await run(NAMESAKE_CSV, true);
    expect(await countCards()).toBe(2);
  });

  it('отмечает ошибки строк и добавляет корректные строки', async () => {
    const rows = await run(ISSUES_CSV);
    const byLine = new Map(rows.map((row) => [row.line, row]));
    expect(byLine.get(2)).toMatchObject({ status: 'error', reason: 'date_format' });
    expect(byLine.get(3)).toMatchObject({ status: 'error', reason: 'date_invalid' });
    expect(byLine.get(4)).toMatchObject({ status: 'error', reason: 'name_parts' });
    expect(byLine.get(5)).toMatchObject({ status: 'error', reason: 'columns' });
    expect(byLine.get(6)).toMatchObject({ status: 'create', reason: 'new_card' });
    expect(byLine.get(7)).toMatchObject({ status: 'create', reason: 'new_card' });
    expect(byLine.get(8)).toMatchObject({ status: 'error', reason: 'name_too_long' });
    expect(byLine.get(9)).toMatchObject({ status: 'error', reason: 'date_format' });
    expect(await countCards()).toBe(0);

    const applied = await run(ISSUES_CSV, true);
    expect(applied.filter((row) => row.status === 'created')).toHaveLength(2);
    expect(applied.filter((row) => row.status === 'error')).toHaveLength(6);
    expect(await countCards()).toBe(2);
  });

  it('даёт приоритет строке с датой независимо от порядка в файле', async () => {
    const rows = await run(UNDATED_CONFLICT_CSV);
    expect(pairs(rows)).toEqual([
      [2, 'skip', 'file_has_dated_row'],
      [3, 'create', 'new_card'],
    ]);
    await run(UNDATED_CONFLICT_CSV, true);
    const cards = await readAll();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ birth_day: 1, birth_month: 1 });
  });

  it('создаёт карточку без даты и пропускает повтор', async () => {
    const rows = await run(UNDATED_CSV);
    expect(pairs(rows)).toEqual([[2, 'create', 'new_card']]);

    const applied = await run(UNDATED_CSV, true);
    expect(pairs(applied)).toEqual([[2, 'created', 'new_card']]);
    const cards = await readAll();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ birth_day: null, birth_month: null });

    expect(pairs(await run(UNDATED_CSV, true))).toEqual([
      [2, 'skip', 'undated_name_match'],
    ]);
  });

  it('считает первой валидной только одну строку без даты', async () => {
    const rows = await run(UNDATED_DUPLICATE_CSV);
    expect(pairs(rows)).toEqual([
      [2, 'create', 'new_card'],
      [3, 'duplicate', 'duplicate_in_file'],
    ]);
    await run(UNDATED_DUPLICATE_CSV, true);
    expect(await countCards()).toBe(1);
  });

  it('пропускает строку без даты при любом совпадении ФИО в реестре', async () => {
    await seed({ firstName: 'Тест', lastName: 'Тестов', middleName: 'Тестович' });
    expect(pairs(await run(UNDATED_CSV))).toEqual([
      [2, 'skip', 'undated_name_match'],
    ]);

    await env.DB.prepare('DELETE FROM athletes').run();
    await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
      birthDate: '05.02',
    });
    expect(pairs(await run(UNDATED_CSV))).toEqual([
      [2, 'skip', 'undated_name_match'],
    ]);
  });

  it('пропускает строку с датой, если ФИО уже есть без даты', async () => {
    await seed({ firstName: 'Тест', lastName: 'Тестов', middleName: 'Тестович' });
    const csv = ['Ф.И.О.,Дата', 'Тестов Тест Тестович,01.01', ''].join('\n');
    expect(pairs(await run(csv, true))).toEqual([
      [2, 'skip', 'dated_name_without_date'],
    ]);
    expect(await countCards()).toBe(1);
  });

  it('создаёт карточку для тёзки с другой датой в реестре', async () => {
    await seed({
      firstName: 'Тест',
      lastName: 'Тестов',
      middleName: 'Тестович',
      birthDate: '02.01',
    });
    const rows = await run(SAMPLE_CSV);
    expect(rows[0]).toMatchObject({ status: 'create', reason: 'new_card' });
  });

  it('нормализует Unicode, регистр и пробелы, но различает «е» и «ё»', async () => {
    await seed({
      firstName: 'Тест',
      lastName: 'Йогов',
      middleName: 'Тестович',
      birthDate: '01.01',
    });
    const decomposed = '\u0438\u0306огов';
    const same = ['Ф.И.О.,Дата', `  ${decomposed}   ТЕСТ  тестович ,01.01`, ''].join('\n');
    expect(pairs(await run(same))).toEqual([[2, 'skip', 'already_in_registry']]);

    await seed({ firstName: 'Пётр', lastName: 'Пёстров', birthDate: '01.01' });
    const other = ['Ф.И.О.,Дата', 'Пестров Петр,01.01', ''].join('\n');
    expect(pairs(await run(other))).toEqual([[2, 'create', 'new_card']]);
  });
});

describe('K4/K5. Повтор после частичного выполнения и формат вывода', () => {
  it('добавляет оставшиеся карточки после частичного выполнения', async () => {
    await run(SAMPLE_CSV, true);
    expect(await countCards()).toBe(3);
    await env.DB.prepare("DELETE FROM athletes WHERE last_name = 'Примерова'").run();
    expect(await countCards()).toBe(2);

    const repeat = await run(SAMPLE_CSV, true);
    expect(pairs(repeat)).toEqual([
      [2, 'skip', 'already_in_registry'],
      [3, 'created', 'new_card'],
      [4, 'skip', 'already_in_registry'],
    ]);
    expect(await countCards()).toBe(3);
  });

  it('выводит счётчики и причины без ФИО и дат', async () => {
    const rows = await run(SAMPLE_CSV);
    const report = buildReport(false, rows);
    expect(report.counts).toMatchObject({ create: 3, created: 0, skip: 0, error: 0 });
    expect(report.hasErrors).toBe(false);

    const text = formatReport(report, {
      inputName: 'synthetic.csv',
      persistTo: '/tmp/synthetic-d1-state',
    });
    expect(text).toContain('строка 2: будет добавлено — новая карточка');
    for (const value of ['Тестов', 'Примерова', 'Образцов', '01.01', '29.02', '03.04']) {
      expect(text).not.toContain(value);
    }
  });

  it('сообщает об ошибках строк в отчёте', async () => {
    const rows = await run(ISSUES_CSV);
    const report = buildReport(false, rows);
    expect(report.hasErrors).toBe(true);
    expect(report.counts.error).toBe(6);
  });
});

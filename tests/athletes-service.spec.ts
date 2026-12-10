import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  archiveAthlete,
  createAthlete,
  getAthlete,
  getAthleteByExternalId,
  getAthleteStats,
  listArchivedAthletes,
  listAthletes,
  listAthletesWithoutPhoto,
  restoreAthlete,
  searchAthletes,
  updateAthlete,
} from '../src/athletes';
import type {
  Athlete,
  AthleteError,
  AthleteResult,
  CreateAthleteInput,
  UpdateAthleteInput,
} from '../src/athletes';
import { updateAthleteStatement } from '../src/db/athletes';
import { stubTelegram } from './helpers';

/**
 * K2–K6 через сервисный слой на локальной D1.
 * Telegram не вызывается, данные синтетические, таблица очищается в каждом тесте.
 */

const NOW = '2026-12-10T09:00:00.000Z';
const LATER = '2026-12-11T09:00:00.000Z';
const LATEST = '2026-12-12T09:00:00.000Z';

async function create(input: CreateAthleteInput): Promise<Athlete> {
  const result = await createAthlete(env.DB, input);
  if (!result.ok) {
    throw new Error(`ожидался успех, получено: ${JSON.stringify(result.error)}`);
  }
  return result.athlete;
}

function failure(result: AthleteResult): AthleteError {
  if (result.ok) {
    throw new Error('ожидалась ошибка, получена успешная запись');
  }
  return result.error;
}

async function setPhoto(id: string, fileId: string | null): Promise<void> {
  await env.DB.prepare('UPDATE athletes SET photo_file_id = ? WHERE id = ?')
    .bind(fileId, id)
    .run();
}

async function readVersion(id: string): Promise<number> {
  const row = await env.DB.prepare('SELECT version FROM athletes WHERE id = ?')
    .bind(id)
    .first<{ version: number }>();
  return row?.version ?? 0;
}

describe('K2. Доменная валидация карточки', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM athletes').run();
  });

  it('обрезает внешние пробелы имени и фамилии', async () => {
    const card = await create({ firstName: '  Иван  ', lastName: ' Петров ' });
    expect(card.firstName).toBe('Иван');
    expect(card.lastName).toBe('Петров');
  });

  it('требует имя и фамилию после обрезки пробелов', async () => {
    const noFirst = failure(await createAthlete(env.DB, { firstName: '   ', lastName: 'Петров' }));
    expect(noFirst.kind).toBe('invalid_input');
    if (noFirst.kind === 'invalid_input') {
      expect(noFirst.issues).toContain('first_name_required');
    }

    const noLast = failure(await createAthlete(env.DB, { firstName: 'Иван', lastName: '' }));
    if (noLast.kind === 'invalid_input') {
      expect(noLast.issues).toContain('last_name_required');
    }
    expect(await getAthleteStats(env.DB)).toEqual({ total: 0, withPhoto: 0, withoutPhoto: 0, withoutBirthDate: 0 });
  });

  it('принимает дату одним полем в формате ДД.ММ', async () => {
    const noDate = await create({ firstName: 'Без', lastName: 'Даты' });
    expect(noDate.birthDay).toBeNull();
    expect(noDate.birthMonth).toBeNull();

    const spring = await create({ firstName: 'Весна', lastName: 'Дата', birthDate: '05.02' });
    expect(spring.birthDay).toBe(5);
    expect(spring.birthMonth).toBe(2);

    const leap = await create({ firstName: 'Високосный', lastName: 'День', birthDate: '29.02' });
    expect(leap.birthDay).toBe(29);
    expect(leap.birthMonth).toBe(2);
  });

  it('отклоняет неверный формат и невозможные даты', async () => {
    const badFormat = [
      '5.2',
      '05/02',
      '05.02.2000',
      ' 05.02',
      '05.02 ',
      '05. 02',
      '0502',
      '05-02',
      '',
    ];
    for (const birthDate of badFormat) {
      const error = failure(
        await createAthlete(env.DB, { firstName: 'Иван', lastName: 'Петров', birthDate }),
      );
      if (error.kind !== 'invalid_input' || !error.issues.includes('birth_date_format')) {
        throw new Error(`ожидался отказ формата: ${JSON.stringify(birthDate)}`);
      }
    }

    const badCalendar = ['31.04', '30.02', '00.05', '05.13', '32.01'];
    for (const birthDate of badCalendar) {
      const error = failure(
        await createAthlete(env.DB, { firstName: 'Иван', lastName: 'Петров', birthDate }),
      );
      if (error.kind !== 'invalid_input' || !error.issues.includes('birth_date_invalid')) {
        throw new Error(`ожидался отказ календаря: ${JSON.stringify(birthDate)}`);
      }
    }

    expect(await getAthleteStats(env.DB)).toEqual({ total: 0, withPhoto: 0, withoutPhoto: 0, withoutBirthDate: 0 });
  });

  it('отклоняет прежний ввод через раздельные поля дня и месяца', async () => {
    const legacyCreate = { firstName: 'Иван', lastName: 'Петров', birthDay: 5, birthMonth: 2 };
    const createError = failure(
      await createAthlete(env.DB, legacyCreate as unknown as CreateAthleteInput),
    );
    if (createError.kind !== 'invalid_input') {
      throw new Error('ожидался отказ раздельного ввода при создании');
    }
    expect(createError.issues).toContain('birth_date_split_fields');
    expect(await getAthleteStats(env.DB)).toEqual({ total: 0, withPhoto: 0, withoutPhoto: 0, withoutBirthDate: 0 });

    const card = await create({ firstName: 'Иван', lastName: 'Петров', birthDate: '05.02' });
    const legacyUpdate = {
      id: card.id,
      expectedVersion: card.version,
      birthDay: 6,
      birthMonth: 3,
    };
    const updateError = failure(
      await updateAthlete(env.DB, legacyUpdate as unknown as UpdateAthleteInput),
    );
    if (updateError.kind !== 'invalid_input') {
      throw new Error('ожидался отказ раздельного ввода при правке');
    }
    expect(updateError.issues).toContain('birth_date_split_fields');
    expect(await readVersion(card.id)).toBe(card.version);
    expect((await getAthlete(env.DB, card.id))?.birthDay).toBe(5);
  });

  it('хранит служебные даты в UTC и не меняет дату создания при правке', async () => {
    const card = await create({ firstName: 'Иван', lastName: 'Петров', now: NOW });
    expect(card.createdAt).toBe(NOW);
    expect(card.updatedAt).toBe(NOW);

    const updated = await updateAthlete(env.DB, {
      id: card.id,
      expectedVersion: card.version,
      firstName: 'Иоанн',
      now: LATER,
    });
    if (!updated.ok) {
      throw new Error('ожидался успех правки');
    }
    expect(updated.athlete.createdAt).toBe(NOW);
    expect(updated.athlete.updatedAt).toBe(LATER);

    const automatic = await create({ firstName: 'Аврора', lastName: 'Время' });
    expect(automatic.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('сравнивает внешний ID как точную строку', async () => {
    const padded = await create({ firstName: 'Первый', lastName: 'Номер', externalId: '007' });
    const plain = await create({ firstName: 'Второй', lastName: 'Номер', externalId: '7' });

    expect((await getAthleteByExternalId(env.DB, '007'))?.id).toBe(padded.id);
    expect((await getAthleteByExternalId(env.DB, '7'))?.id).toBe(plain.id);
    expect(await getAthleteByExternalId(env.DB, '007 ')).toBeNull();
    expect(await getAthleteByExternalId(env.DB, ' 007')).toBeNull();

    const upper = await create({ firstName: 'Третий', lastName: 'Номер', externalId: 'ABC-001' });
    const lower = await create({ firstName: 'Четвёртый', lastName: 'Номер', externalId: 'abc-001' });
    expect((await getAthleteByExternalId(env.DB, 'ABC-001'))?.id).toBe(upper.id);
    expect((await getAthleteByExternalId(env.DB, 'abc-001'))?.id).toBe(lower.id);
  });

  it('отклоняет повтор заданного внешнего ID без частичной записи', async () => {
    const card = await create({ firstName: 'Иван', lastName: 'Петров', externalId: 'REG-1' });

    const duplicate = failure(
      await createAthlete(env.DB, { firstName: 'Другой', lastName: 'Петров', externalId: 'REG-1' }),
    );
    expect(duplicate.kind).toBe('duplicate_external_id');
    expect(await getAthleteStats(env.DB)).toMatchObject({ total: 1 });

    const second = await create({ firstName: 'Пётр', lastName: 'Петров', externalId: 'REG-2' });
    const conflict = failure(
      await updateAthlete(env.DB, {
        id: second.id,
        expectedVersion: second.version,
        externalId: 'REG-1',
      }),
    );
    expect(conflict.kind).toBe('duplicate_external_id');
    expect((await getAthlete(env.DB, second.id))?.externalId).toBe('REG-2');
    expect(await readVersion(second.id)).toBe(card.version);
  });

  it('сохраняет дату без поля birthDate, заменяет целиком и очищает через null', async () => {
    const card = await create({
      firstName: 'Иван',
      lastName: 'Петров',
      birthDate: '05.05',
      now: NOW,
    });

    const renamed = await updateAthlete(env.DB, {
      id: card.id,
      expectedVersion: card.version,
      firstName: 'Иоанн',
      now: LATER,
    });
    if (!renamed.ok) {
      throw new Error('ожидалась правка без смены даты');
    }
    expect(renamed.athlete.birthDay).toBe(5);
    expect(renamed.athlete.birthMonth).toBe(5);
    expect(renamed.athlete.updatedAt).toBe(LATER);

    const replaced = await updateAthlete(env.DB, {
      id: card.id,
      expectedVersion: renamed.athlete.version,
      birthDate: '29.02',
      now: LATER,
    });
    if (!replaced.ok) {
      throw new Error('ожидалась замена даты');
    }
    expect(replaced.athlete.birthDay).toBe(29);
    expect(replaced.athlete.birthMonth).toBe(2);

    const invalid = failure(
      await updateAthlete(env.DB, {
        id: card.id,
        expectedVersion: replaced.athlete.version,
        birthDate: '31.04',
        now: LATEST,
      }),
    );
    if (invalid.kind === 'invalid_input') {
      expect(invalid.issues).toContain('birth_date_invalid');
    } else {
      throw new Error('ожидался отказ невозможной даты при правке');
    }
    const unchanged = await getAthlete(env.DB, card.id);
    expect(unchanged?.birthDay).toBe(29);
    expect(unchanged?.birthMonth).toBe(2);
    expect(unchanged?.version).toBe(replaced.athlete.version);
    expect(unchanged?.updatedAt).toBe(LATER);

    const cleared = await updateAthlete(env.DB, {
      id: card.id,
      expectedVersion: replaced.athlete.version,
      birthDate: null,
      now: LATER,
    });
    if (!cleared.ok) {
      throw new Error('ожидалась очистка даты');
    }
    expect(cleared.athlete.birthDay).toBeNull();
    expect(cleared.athlete.birthMonth).toBeNull();
  });
});

describe('K3. Списки, поиск и статистика', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM athletes').run();
  });

  it('ограничивает пагинацию и по умолчанию отдаёт до 8 карточек', async () => {
    for (let index = 0; index < 10; index += 1) {
      await create({ firstName: 'Иван', lastName: 'Петров' });
    }

    const page = await listAthletes(env.DB);
    expect(page.items).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(page.limit).toBe(DEFAULT_PAGE_SIZE);
    expect(page.offset).toBe(0);
    expect(page.total).toBe(10);

    const capped = await listAthletes(env.DB, { limit: 1000 });
    expect(capped.limit).toBe(MAX_PAGE_SIZE);

    const fallback = await listAthletes(env.DB, { limit: 0, offset: -5 });
    expect(fallback.limit).toBe(DEFAULT_PAGE_SIZE);
    expect(fallback.offset).toBe(0);
  });

  it('не теряет тёзок между страницами при неизменном наборе', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      ids.push((await create({ firstName: 'Иван', lastName: 'Петров' })).id);
    }

    const seen: string[] = [];
    for (let offset = 0; offset < 6; offset += 2) {
      const page = await listAthletes(env.DB, { limit: 2, offset });
      seen.push(...page.items.map((card) => card.id));
    }

    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual([...ids].sort());
  });

  it('ищет по кириллице без учёта регистра и по сочетанию имени и фамилии', async () => {
    const ivаn = await create({ firstName: 'Иван', lastName: 'Петров' });
    await create({ firstName: 'Мария', lastName: 'Сидорова' });

    expect((await searchAthletes(env.DB, { query: 'иВАН' })).items.map((c) => c.id)).toEqual([
      ivаn.id,
    ]);
    expect((await searchAthletes(env.DB, { query: 'ПЕТРОВ' })).total).toBe(1);
    expect((await searchAthletes(env.DB, { query: 'Иван Петров' })).total).toBe(1);
    expect((await searchAthletes(env.DB, { query: 'петров иван' })).total).toBe(1);
    expect((await searchAthletes(env.DB, { query: 'иван сидорова' })).total).toBe(0);
  });

  it('сближает «е» и «ё» только для поиска и не меняет отображаемое имя', async () => {
    const card = await create({ firstName: 'Артём', lastName: 'Семёнов' });

    const byE = await searchAthletes(env.DB, { query: 'артем' });
    expect(byE.items.map((item) => item.id)).toEqual([card.id]);
    expect(byE.items[0]?.firstName).toBe('Артём');
    expect((await searchAthletes(env.DB, { query: 'семенов' })).total).toBe(1);
  });

  it('обрабатывает служебные символы запроса как данные', async () => {
    await create({ firstName: 'Пётр', lastName: '100%' });
    await create({ firstName: 'Олег', lastName: "O'Brien" });
    await create({ firstName: 'Иван', lastName: 'Петров' });

    expect((await searchAthletes(env.DB, { query: '%' })).total).toBe(1);
    expect((await searchAthletes(env.DB, { query: "'" })).total).toBe(1);
    const injection = await searchAthletes(env.DB, { query: "'; DROP TABLE athletes;--" });
    expect(injection.total).toBe(0);
    expect((await getAthleteStats(env.DB)).total).toBe(3);
  });

  it('возвращает статистику активных карточек и нули в пустой базе', async () => {
    expect(await getAthleteStats(env.DB)).toEqual({ total: 0, withPhoto: 0, withoutPhoto: 0, withoutBirthDate: 0 });

    const withPhoto = await create({ firstName: 'С', lastName: 'Фото' });
    await create({ firstName: 'Без', lastName: 'Фото' });
    await setPhoto(withPhoto.id, 'synthetic-photo-id');

    expect(await getAthleteStats(env.DB)).toEqual({
      total: 2,
      withPhoto: 1,
      withoutPhoto: 1,
      withoutBirthDate: 2,
    });
  });

  it('показывает в списке без фото только активные карточки без снимка', async () => {
    const withPhoto = await create({ firstName: 'С', lastName: 'Фото' });
    const withoutPhoto = await create({ firstName: 'Без', lastName: 'Фото' });
    const archived = await create({ firstName: 'В', lastName: 'Архиве' });
    await setPhoto(withPhoto.id, 'synthetic-photo-id');
    await archiveAthlete(env.DB, { id: archived.id, expectedVersion: archived.version });

    const page = await listAthletesWithoutPhoto(env.DB);
    expect(page.items.map((item) => item.id)).toEqual([withoutPhoto.id]);
    expect(page.total).toBe(1);
  });
});

describe('K4. Правка и контроль версии', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM athletes').run();
  });

  it('меняет только разрешённые поля и сохраняет ID, дату создания и фото', async () => {
    const card = await create({
      firstName: 'Иван',
      lastName: 'Петров',
      middleName: 'Иванович',
      birthDate: '05.05',
      now: NOW,
    });
    await setPhoto(card.id, 'synthetic-photo-id');

    const result = await updateAthlete(env.DB, {
      id: card.id,
      expectedVersion: card.version,
      firstName: 'Иоанн',
      now: LATER,
    });
    if (!result.ok) {
      throw new Error('ожидался успех правки');
    }
    expect(result.athlete.id).toBe(card.id);
    expect(result.athlete.createdAt).toBe(NOW);
    expect(result.athlete.updatedAt).toBe(LATER);
    expect(result.athlete.photoFileId).toBe('synthetic-photo-id');
    expect(result.athlete.firstName).toBe('Иоанн');
    expect(result.athlete.lastName).toBe('Петров');
    expect(result.athlete.middleName).toBe('Иванович');
    expect(result.athlete.birthDay).toBe(5);
    expect(result.athlete.version).toBe(card.version + 1);
  });

  it('различает отсутствие карточки, конфликт версии и неверный ввод', async () => {
    const missing = failure(
      await updateAthlete(env.DB, {
        id: crypto.randomUUID(),
        expectedVersion: 1,
        firstName: 'Нет',
      }),
    );
    expect(missing.kind).toBe('not_found');

    const card = await create({ firstName: 'Иван', lastName: 'Петров', now: NOW });
    const conflict = failure(
      await updateAthlete(env.DB, {
        id: card.id,
        expectedVersion: 99,
        firstName: 'Иоанн',
      }),
    );
    expect(conflict).toEqual({ kind: 'version_conflict', currentVersion: card.version });
    expect((await getAthlete(env.DB, card.id))?.firstName).toBe('Иван');

    const invalid = failure(
      await updateAthlete(env.DB, {
        id: card.id,
        expectedVersion: card.version,
        firstName: '   ',
      }),
    );
    if (invalid.kind === 'invalid_input') {
      expect(invalid.issues).toContain('first_name_required');
    }
    expect(await readVersion(card.id)).toBe(card.version);

    const badVersion = failure(
      await updateAthlete(env.DB, { id: card.id, expectedVersion: 0, firstName: 'Иоанн' }),
    );
    if (badVersion.kind === 'invalid_input') {
      expect(badVersion.issues).toContain('version_invalid');
    }
  });

  it('пропускает ровно одну из двух параллельных записей с одинаковой версией', async () => {
    const card = await create({ firstName: 'Иван', lastName: 'Петров' });

    const [first, second] = await Promise.all([
      updateAthlete(env.DB, {
        id: card.id,
        expectedVersion: card.version,
        firstName: 'Первый',
        now: LATER,
      }),
      updateAthlete(env.DB, {
        id: card.id,
        expectedVersion: card.version,
        firstName: 'Второй',
        now: LATER,
      }),
    ]);

    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    const rejected = first.ok ? second : first;
    expect(failure(rejected)).toMatchObject({ kind: 'version_conflict' });
    expect(await readVersion(card.id)).toBe(card.version + 1);
  });

  it('не выполняет условную запись при устаревшей версии', async () => {
    const card = await create({ firstName: 'Иван', lastName: 'Петров', now: NOW });

    const [firstWrite, secondWrite] = await Promise.all([
      updateAthleteStatement(env.DB, {
        externalId: null,
        firstName: 'Первый',
        lastName: 'Петров',
        middleName: null,
        birthDay: null,
        birthMonth: null,
        updatedAt: LATER,
        id: card.id,
        expectedVersion: card.version,
      }).run(),
      updateAthleteStatement(env.DB, {
        externalId: null,
        firstName: 'Второй',
        lastName: 'Петров',
        middleName: null,
        birthDay: null,
        birthMonth: null,
        updatedAt: LATER,
        id: card.id,
        expectedVersion: card.version,
      }).run(),
    ]);

    expect(firstWrite.meta?.changes).toBe(1);
    expect(secondWrite.meta?.changes).toBe(0);
    expect((await getAthlete(env.DB, card.id))?.firstName).toBe('Первый');
  });
});

describe('K5. Обратимая архивация', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM athletes').run();
  });

  it('сохраняет данные карточки и исключает архив из активных выборок', async () => {
    const card = await create({
      firstName: 'Иван',
      lastName: 'Петров',
      birthDate: '05.05',
      now: NOW,
    });
    await setPhoto(card.id, 'synthetic-photo-id');

    const archived = await archiveAthlete(env.DB, {
      id: card.id,
      expectedVersion: card.version,
      now: LATER,
    });
    if (!archived.ok) {
      throw new Error('ожидалась архивация');
    }
    expect(archived.athlete.isActive).toBe(false);
    expect(archived.athlete.version).toBe(card.version + 1);
    expect(archived.athlete.birthDay).toBe(5);
    expect(archived.athlete.birthMonth).toBe(5);
    expect(archived.athlete.photoFileId).toBe('synthetic-photo-id');
    expect(archived.athlete.createdAt).toBe(NOW);

    expect((await listAthletes(env.DB)).total).toBe(0);
    expect((await searchAthletes(env.DB, { query: 'Иван' })).total).toBe(0);
    expect((await listAthletesWithoutPhoto(env.DB)).total).toBe(0);
    expect(await getAthleteStats(env.DB)).toEqual({ total: 0, withPhoto: 0, withoutPhoto: 0, withoutBirthDate: 0 });

    const archivePage = await listArchivedAthletes(env.DB);
    expect(archivePage.items.map((item) => item.id)).toEqual([card.id]);
    expect((await getAthlete(env.DB, card.id))?.isActive).toBe(false);
    expect((await listAthletes(env.DB, { includeArchived: true })).total).toBe(1);
    expect((await searchAthletes(env.DB, { query: 'Иван', includeArchived: true })).total).toBe(1);
  });

  it('не разрешает обычную правку архива и запись с устаревшей версией', async () => {
    const card = await create({ firstName: 'Иван', lastName: 'Петров', now: NOW });
    const archived = await archiveAthlete(env.DB, { id: card.id, expectedVersion: card.version });
    if (!archived.ok) {
      throw new Error('ожидалась архивация');
    }

    const edit = failure(
      await updateAthlete(env.DB, {
        id: card.id,
        expectedVersion: archived.athlete.version,
        firstName: 'Иоанн',
      }),
    );
    expect(edit.kind).toBe('archived');
    expect((await getAthlete(env.DB, card.id))?.firstName).toBe('Иван');

    const stale = failure(
      await archiveAthlete(env.DB, { id: card.id, expectedVersion: card.version }),
    );
    expect(stale).toMatchObject({ kind: 'version_conflict' });
    expect(await readVersion(card.id)).toBe(archived.athlete.version);

    const repeated = failure(
      await archiveAthlete(env.DB, { id: card.id, expectedVersion: archived.athlete.version }),
    );
    expect(repeated.kind).toBe('already_archived');
  });

  it('возвращает восстановленную карточку в активные выборки', async () => {
    const card = await create({ firstName: 'Иван', lastName: 'Петров', now: NOW });
    const archived = await archiveAthlete(env.DB, { id: card.id, expectedVersion: card.version });
    if (!archived.ok) {
      throw new Error('ожидалась архивация');
    }

    const restored = await restoreAthlete(env.DB, {
      id: card.id,
      expectedVersion: archived.athlete.version,
      now: LATER,
    });
    if (!restored.ok) {
      throw new Error('ожидалось восстановление');
    }
    expect(restored.athlete.isActive).toBe(true);
    expect(restored.athlete.version).toBe(archived.athlete.version + 1);
    expect((await listAthletes(env.DB)).items.map((item) => item.id)).toEqual([card.id]);
    expect((await listArchivedAthletes(env.DB)).total).toBe(0);
    expect((await getAthleteStats(env.DB)).total).toBe(1);

    const stale = failure(
      await restoreAthlete(env.DB, { id: card.id, expectedVersion: archived.athlete.version }),
    );
    expect(stale).toMatchObject({ kind: 'version_conflict' });

    const repeated = failure(
      await restoreAthlete(env.DB, { id: card.id, expectedVersion: restored.athlete.version }),
    );
    expect(repeated.kind).toBe('already_active');
  });

  it('сообщает об отсутствии карточки при архивации', async () => {
    const missing = failure(
      await archiveAthlete(env.DB, { id: crypto.randomUUID(), expectedVersion: 1 }),
    );
    expect(missing.kind).toBe('not_found');
  });
});

describe('K6. Безопасность операций', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM athletes').run();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('не вызывает Telegram и не логирует содержимое карточек', async () => {
    const telegram = stubTelegram();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const card = await create({
        firstName: 'Секретный',
        lastName: 'Спортсмен',
        externalId: 'REG-SECRET',
      });
      await setPhoto(card.id, 'synthetic-secret-photo');
      await getAthlete(env.DB, card.id);
      await listAthletes(env.DB);
      await searchAthletes(env.DB, { query: 'Секретный' });
      await listAthletesWithoutPhoto(env.DB);
      await getAthleteStats(env.DB);
      const updated = await updateAthlete(env.DB, {
        id: card.id,
        expectedVersion: card.version,
        firstName: 'Обновлённый',
      });
      if (!updated.ok) {
        throw new Error('ожидался успех правки');
      }
      await archiveAthlete(env.DB, { id: card.id, expectedVersion: updated.athlete.version });
      await listArchivedAthletes(env.DB);

      expect(telegram.calls).toHaveLength(0);
      expect(log).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      telegram.restore();
    }
  });

  it('сохраняет служебные символы в именах как данные', async () => {
    const card = await create({
      firstName: 'Иван',
      lastName: "O'Brien; DROP TABLE athletes;--",
    });
    expect((await getAthlete(env.DB, card.id))?.lastName).toBe("O'Brien; DROP TABLE athletes;--");
    expect((await searchAthletes(env.DB, { query: "O'Brien" })).total).toBe(1);
    expect((await getAthleteStats(env.DB)).total).toBe(1);
  });
});

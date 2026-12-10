import {
  countAthletes,
  insertAthleteStatement,
  readAthleteRow,
  readAthleteRowByExternalId,
  readAthleteStats,
  selectAthletePage,
  selectAthletesWithBirthDate,
  setPhotoStatement,
  setAthleteActiveStatement,
  updateAthleteStatement,
  type AthleteFilter,
  type AthleteRow,
} from '../db/athletes';
import { fieldsFromRow, toAthlete } from './mapping';
import type {
  Athlete,
  AthletePage,
  AthletePageInput,
  AthleteResult,
  AthleteSearchInput,
  AthleteStats,
  AthleteVersionInput,
  CreateAthleteInput,
  SetAthletePhotoInput,
  UpdateAthleteInput,
  ValidationIssue,
} from './types';
import {
  isValidVersion,
  mergeUpdateFields,
  normalizePage,
  searchTokens,
  validateCreateFields,
  validateTimestamp,
} from './validation';

/**
 * Сервисный слой реестра спортсменов.
 *
 * Правила:
 *   * все запросы параметризованы, содержимое карточек не логируется;
 *   * обычная правка не трогает ID, дату создания и фото;
 *   * изменение всегда условное по ожидаемой версии, поэтому из двух
 *     параллельных записей проходит ровно одна;
 *   * архив исключается из активных выборок, но читается по ID;
 *   * Telegram и другие сетевые вызовы не используются.
 */

function invalid(issues: ValidationIssue[]): AthleteResult {
  return { ok: false, error: { kind: 'invalid_input', issues } };
}

function isExternalIdConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('UNIQUE constraint failed') && message.includes('external_id');
}

async function readAthlete(db: D1Database, id: string): Promise<Athlete> {
  const row = await readAthleteRow(db, id);
  if (row === null) {
    throw new Error('athlete_row_missing_after_write');
  }
  return toAthlete(row);
}

type WriteAction = 'update' | 'archive' | 'restore';

/** Причина неуспешной условной записи: карточки нет, версия устарела или состояние не то. */
async function resolveWriteMiss(
  db: D1Database,
  input: { id: string; expectedVersion: number; action: WriteAction },
): Promise<AthleteResult> {
  const row = await readAthleteRow(db, input.id);
  if (row === null) {
    return { ok: false, error: { kind: 'not_found' } };
  }
  if (row.version !== input.expectedVersion) {
    return { ok: false, error: { kind: 'version_conflict', currentVersion: row.version } };
  }
  if (input.action === 'update') {
    return { ok: false, error: { kind: 'archived' } };
  }
  return {
    ok: false,
    error: { kind: input.action === 'archive' ? 'already_archived' : 'already_active' },
  };
}

export async function createAthlete(
  db: D1Database,
  input: CreateAthleteInput,
): Promise<AthleteResult> {
  const fields = validateCreateFields(input);
  if (!fields.ok) {
    return invalid(fields.issues);
  }
  const now = validateTimestamp(input.now);
  if (!now.ok) {
    return invalid(now.issues);
  }

  const id = crypto.randomUUID();
  try {
    await insertAthleteStatement(db, {
      id,
      externalId: fields.value.externalId,
      firstName: fields.value.firstName,
      lastName: fields.value.lastName,
      middleName: fields.value.middleName,
      birthDay: fields.value.birthDay,
      birthMonth: fields.value.birthMonth,
      photoFileId: null,
      isActive: 1,
      version: 1,
      createdAt: now.value,
      updatedAt: now.value,
    }).run();
  } catch (error) {
    if (fields.value.externalId !== null && isExternalIdConflict(error)) {
      return { ok: false, error: { kind: 'duplicate_external_id' } };
    }
    throw error;
  }

  return { ok: true, athlete: await readAthlete(db, id) };
}

/** Чтение карточки по внутреннему ID: архивная карточка тоже читается. */
export async function getAthlete(db: D1Database, id: string): Promise<Athlete | null> {
  const row = await readAthleteRow(db, id);
  return row === null ? null : toAthlete(row);
}

/** Точное сравнение внешнего ID: строки без преобразований и числовых догадок. */
export async function getAthleteByExternalId(
  db: D1Database,
  externalId: string,
): Promise<Athlete | null> {
  const row = await readAthleteRowByExternalId(db, externalId);
  return row === null ? null : toAthlete(row);
}

export async function updateAthlete(
  db: D1Database,
  input: UpdateAthleteInput,
): Promise<AthleteResult> {
  if (!isValidVersion(input.expectedVersion)) {
    return invalid(['version_invalid']);
  }

  const current = await readAthleteRow(db, input.id);
  if (current === null) {
    return { ok: false, error: { kind: 'not_found' } };
  }
  if (current.version !== input.expectedVersion) {
    return { ok: false, error: { kind: 'version_conflict', currentVersion: current.version } };
  }
  if (current.is_active !== 1) {
    return { ok: false, error: { kind: 'archived' } };
  }

  const merged = mergeUpdateFields(fieldsFromRow(current), input);
  if (!merged.ok) {
    return invalid(merged.issues);
  }
  const now = validateTimestamp(input.now);
  if (!now.ok) {
    return invalid(now.issues);
  }

  let changes = 0;
  try {
    const result = await updateAthleteStatement(db, {
      externalId: merged.value.externalId,
      firstName: merged.value.firstName,
      lastName: merged.value.lastName,
      middleName: merged.value.middleName,
      birthDay: merged.value.birthDay,
      birthMonth: merged.value.birthMonth,
      updatedAt: now.value,
      id: input.id,
      expectedVersion: input.expectedVersion,
    }).run();
    changes = result.meta?.changes ?? 0;
  } catch (error) {
    if (merged.value.externalId !== null && isExternalIdConflict(error)) {
      return { ok: false, error: { kind: 'duplicate_external_id' } };
    }
    throw error;
  }

  if (changes !== 1) {
    return resolveWriteMiss(db, {
      id: input.id,
      expectedVersion: input.expectedVersion,
      action: 'update',
    });
  }
  return { ok: true, athlete: await readAthlete(db, input.id) };
}

const MAX_PHOTO_FILE_ID_LENGTH = 512;

/**
 * Запись фото условна по ожидаемой версии: из двух параллельных записей проходит одна.
 * Остальные поля карточки не меняются, архивная карточка не пишется.
 */
export async function setAthletePhoto(
  db: D1Database,
  input: SetAthletePhotoInput,
): Promise<AthleteResult> {
  if (!isValidVersion(input.expectedVersion)) {
    return invalid(['version_invalid']);
  }
  const fileId = input.photoFileId;
  if (
    typeof fileId !== 'string' ||
    fileId.length === 0 ||
    fileId.length > MAX_PHOTO_FILE_ID_LENGTH ||
    /[\u0000-\u001F\u007F\s]/.test(fileId)
  ) {
    return invalid(['photo_file_id_invalid']);
  }
  const now = validateTimestamp(input.now);
  if (!now.ok) {
    return invalid(now.issues);
  }

  const result = await setPhotoStatement(db, {
    photoFileId: fileId,
    updatedAt: now.value,
    id: input.id,
    expectedVersion: input.expectedVersion,
  }).run();

  if ((result.meta?.changes ?? 0) !== 1) {
    return resolveWriteMiss(db, {
      id: input.id,
      expectedVersion: input.expectedVersion,
      action: 'update',
    });
  }
  return { ok: true, athlete: await readAthlete(db, input.id) };
}

export async function archiveAthlete(
  db: D1Database,
  input: AthleteVersionInput,
): Promise<AthleteResult> {
  return setActive(db, input, false);
}

export async function restoreAthlete(
  db: D1Database,
  input: AthleteVersionInput,
): Promise<AthleteResult> {
  return setActive(db, input, true);
}

async function setActive(
  db: D1Database,
  input: AthleteVersionInput,
  active: boolean,
): Promise<AthleteResult> {
  if (!isValidVersion(input.expectedVersion)) {
    return invalid(['version_invalid']);
  }
  const now = validateTimestamp(input.now);
  if (!now.ok) {
    return invalid(now.issues);
  }

  const result = await setAthleteActiveStatement(db, {
    id: input.id,
    expectedVersion: input.expectedVersion,
    now: now.value,
    active,
  }).run();

  if ((result.meta?.changes ?? 0) !== 1) {
    return resolveWriteMiss(db, {
      id: input.id,
      expectedVersion: input.expectedVersion,
      action: active ? 'restore' : 'archive',
    });
  }
  return { ok: true, athlete: await readAthlete(db, input.id) };
}

async function readPage(
  db: D1Database,
  filter: AthleteFilter,
  input: AthletePageInput,
): Promise<AthletePage> {
  const { limit, offset } = normalizePage(input);
  const [rows, total] = await Promise.all([
    selectAthletePage(db, { ...filter, limit, offset }),
    countAthletes(db, filter),
  ]);
  return { items: rows.map((row: AthleteRow) => toAthlete(row)), total, limit, offset };
}

/** Список карточек с пагинацией; по умолчанию только активные. */
export async function listAthletes(
  db: D1Database,
  input: AthletePageInput = {},
): Promise<AthletePage> {
  const filter: AthleteFilter = { active: input.includeArchived === true ? 'any' : 'only' };
  return readPage(db, filter, input);
}

/**
 * Поиск по имени, фамилии и отчеству без учёта регистра.
 * Каждая часть запроса должна встретиться в карточке, поэтому сочетание
 * «имя фамилия» находится в любом порядке. Символы запроса остаются данными.
 */
export async function searchAthletes(
  db: D1Database,
  input: AthleteSearchInput,
): Promise<AthletePage> {
  const tokens = searchTokens(input.query);
  if (tokens.length === 0) {
    const { limit, offset } = normalizePage(input);
    return { items: [], total: 0, limit, offset };
  }
  const filter: AthleteFilter = {
    active: input.includeArchived === true ? 'any' : 'only',
    tokens,
  };
  return readPage(db, filter, input);
}

/** Список активных карточек без фото. */
export async function listAthletesWithoutPhoto(
  db: D1Database,
  input: AthletePageInput = {},
): Promise<AthletePage> {
  return readPage(db, { active: 'only', withoutPhoto: true }, input);
}

/** Явная выборка архива: активные карточки в неё не попадают. */
export async function listArchivedAthletes(
  db: D1Database,
  input: AthletePageInput = {},
): Promise<AthletePage> {
  return readPage(db, { active: 'archived' }, input);
}

/** Статистика активных карточек: в пустой базе нули. */
export async function getAthleteStats(db: D1Database): Promise<AthleteStats> {
  const { total, withPhoto, withoutBirthDate } = await readAthleteStats(db);
  return { total, withPhoto, withoutPhoto: total - withPhoto, withoutBirthDate };
}

/** Активные карточки с датой рождения для календарной подборки: один запрос. */
export async function listAthletesWithBirthDate(db: D1Database): Promise<Athlete[]> {
  const rows = await selectAthletesWithBirthDate(db);
  return rows.map((row: AthleteRow) => toAthlete(row));
}

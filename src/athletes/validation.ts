import type {
  CreateAthleteInput,
  UpdateAthleteInput,
  ValidationIssue,
} from './types';

/**
 * Доменная валидация карточки.
 *
 * Сервис обрезает внешние пробелы имён, проверяет пару «день и месяц»
 * и не преобразует внешний ID. Те же ограничения продублированы в D1,
 * чтобы прямая запись не создавала некорректную карточку.
 */

export const MAX_NAME_LENGTH = 100;
export const MAX_EXTERNAL_ID_LENGTH = 100;
export const DEFAULT_PAGE_SIZE = 8;
export const MAX_PAGE_SIZE = 50;
export const MAX_SEARCH_TOKENS = 8;
export const MAX_SEARCH_LENGTH = 200;

/** Допустимое число дней по месяцам: 29.02 допустимо, год не хранится. */
const DAYS_IN_MONTH: ReadonlyArray<number> = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;

export interface AthleteFields {
  firstName: string;
  lastName: string;
  middleName: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  externalId: string | null;
}

export type ValidationOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; issues: ValidationIssue[] };

/**
 * Свёртка для поиска: регистр и «ё» приводятся к общему виду.
 * Совпадает со `foldSql` в `src/db/athletes.ts`, поэтому сравнение идёт
 * по одному правилу, а отображаемые имена не меняются.
 */
export function foldText(value: string): string {
  return value.toLowerCase().replace(/ё/g, 'е');
}

/** Мягкая очистка ввода без изменения внутренних пробелов отображаемого имени. */
export function normalizeName(value: string): string {
  return value.trim();
}

export function daysInMonth(month: number): number {
  return DAYS_IN_MONTH[month - 1] ?? 0;
}

export function isValidBirthDate(day: number, month: number): boolean {
  return (
    Number.isInteger(day) &&
    Number.isInteger(month) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(month)
  );
}

function readName(
  value: string | null | undefined,
  issues: ValidationIssue[],
  codes: { required?: ValidationIssue; tooLong: ValidationIssue },
): string | null {
  if (value === undefined || value === null) {
    if (codes.required !== undefined) {
      issues.push(codes.required);
    }
    return null;
  }
  if (typeof value !== 'string') {
    if (codes.required !== undefined) {
      issues.push(codes.required);
    }
    return null;
  }
  const normalized = normalizeName(value);
  if (normalized.length === 0) {
    if (codes.required !== undefined) {
      issues.push(codes.required);
    }
    return null;
  }
  if (normalized.length > MAX_NAME_LENGTH) {
    issues.push(codes.tooLong);
    return null;
  }
  return normalized;
}

/** Строгий формат ввода даты рождения: ровно `ДД.ММ` с ведущими нулями. */
const BIRTH_DATE_PATTERN = /^(\d{2})\.(\d{2})$/;

/**
 * Дата рождения принимается только целиком и только в формате `ДД.ММ`.
 * Отклоняются одиночные цифры (`5.2`), другой разделитель (`05/02`),
 * год (`05.02.2000`), пробелы и невозможные даты (`31.04`).
 * В D1 по-прежнему сохраняются только день и месяц.
 */
function readBirthDate(
  value: string | null | undefined,
  issues: ValidationIssue[],
): { day: number | null; month: number | null } {
  if (value === undefined || value === null) {
    return { day: null, month: null };
  }
  if (typeof value !== 'string') {
    issues.push('birth_date_format');
    return { day: null, month: null };
  }
  const match = BIRTH_DATE_PATTERN.exec(value);
  if (match === null) {
    issues.push('birth_date_format');
    return { day: null, month: null };
  }
  const day = Number(match[1]);
  const month = Number(match[2]);
  if (!isValidBirthDate(day, month)) {
    issues.push('birth_date_invalid');
    return { day: null, month: null };
  }
  return { day, month };
}

/** Прежний ввод через раздельные поля дня и месяца больше не принимается. */
const SPLIT_BIRTH_FIELDS = ['birthDay', 'birthMonth'] as const;

function readSplitBirthFields(input: object): ValidationIssue[] {
  const record = input as Record<string, unknown>;
  const present = SPLIT_BIRTH_FIELDS.some((field) => record[field] !== undefined);
  return present ? ['birth_date_split_fields'] : [];
}

function readExternalId(
  value: string | null | undefined,
  issues: ValidationIssue[],
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    issues.push('external_id_invalid');
    return null;
  }
  if (value.trim().length === 0 || CONTROL_CHARACTERS.test(value)) {
    issues.push('external_id_invalid');
    return null;
  }
  if (value.length > MAX_EXTERNAL_ID_LENGTH) {
    issues.push('external_id_too_long');
    return null;
  }
  // Внешний ID сравнивается как точная строка: обрезки и преобразований нет.
  return value;
}

export function validateCreateFields(
  input: CreateAthleteInput,
): ValidationOutcome<AthleteFields> {
  const issues: ValidationIssue[] = readSplitBirthFields(input);

  const firstName = readName(input.firstName, issues, {
    required: 'first_name_required',
    tooLong: 'first_name_too_long',
  });
  const lastName = readName(input.lastName, issues, {
    required: 'last_name_required',
    tooLong: 'last_name_too_long',
  });
  const middleName = readName(input.middleName, issues, {
    tooLong: 'middle_name_too_long',
  });
  const birth = readBirthDate(input.birthDate, issues);
  const externalId = readExternalId(input.externalId, issues);

  if (issues.length > 0) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    value: {
      firstName: firstName ?? '',
      lastName: lastName ?? '',
      middleName,
      birthDay: birth.day,
      birthMonth: birth.month,
      externalId,
    },
  };
}

/**
 * Частичная правка: отсутствующее поле берётся из текущей карточки.
 * `null` очищает необязательное поле. Отсутствие `birthDate` сохраняет
 * прежнюю дату, `birthDate: null` очищает день и месяц вместе.
 */
export function mergeUpdateFields(
  current: AthleteFields,
  input: UpdateAthleteInput,
): ValidationOutcome<AthleteFields> {
  const issues: ValidationIssue[] = readSplitBirthFields(input);

  const firstName =
    input.firstName === undefined
      ? current.firstName
      : readName(input.firstName, issues, {
          required: 'first_name_required',
          tooLong: 'first_name_too_long',
        });
  const lastName =
    input.lastName === undefined
      ? current.lastName
      : readName(input.lastName, issues, {
          required: 'last_name_required',
          tooLong: 'last_name_too_long',
        });
  const middleName =
    input.middleName === undefined
      ? current.middleName
      : readName(input.middleName, issues, {
          tooLong: 'middle_name_too_long',
        });

  const birth =
    input.birthDate === undefined
      ? { day: current.birthDay, month: current.birthMonth }
      : readBirthDate(input.birthDate, issues);

  const externalId =
    input.externalId === undefined ? current.externalId : readExternalId(input.externalId, issues);

  if (issues.length > 0) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    value: {
      firstName: firstName ?? '',
      lastName: lastName ?? '',
      middleName,
      birthDay: birth.day,
      birthMonth: birth.month,
      externalId,
    },
  };
}

/** Служебное время: ISO-8601 в UTC. */
export function validateTimestamp(value: string | undefined): ValidationOutcome<string> {
  if (value === undefined) {
    return { ok: true, value: new Date().toISOString() };
  }
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return { ok: false, issues: ['timestamp_invalid'] };
  }
  return { ok: true, value: new Date(timestamp).toISOString() };
}

export function isValidVersion(value: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

export interface PageWindow {
  limit: number;
  offset: number;
}

/** Пагинация ограничена: по умолчанию 8 карточек, но не больше 50. */
export function normalizePage(input: { limit?: number; offset?: number }): PageWindow {
  const requestedLimit =
    input.limit !== undefined && Number.isInteger(input.limit) && input.limit > 0
      ? input.limit
      : DEFAULT_PAGE_SIZE;
  const offset =
    input.offset !== undefined && Number.isInteger(input.offset) && input.offset > 0
      ? input.offset
      : 0;
  return { limit: Math.min(requestedLimit, MAX_PAGE_SIZE), offset };
}

/**
 * Свёрнутые части запроса. Каждая часть должна встретиться в карточке,
 * поэтому «имя фамилия» находит сочетание независимо от порядка слов.
 */
export function searchTokens(query: string): string[] {
  const folded = foldText(query).slice(0, MAX_SEARCH_LENGTH);
  return folded
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .slice(0, MAX_SEARCH_TOKENS);
}

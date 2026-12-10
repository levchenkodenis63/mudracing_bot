/**
 * Доменные типы реестра спортсменов.
 * Поля соответствуют утверждённому составу карточки в PRODUCT.md.
 */

export interface Athlete {
  id: string;
  externalId: string | null;
  firstName: string;
  lastName: string;
  middleName: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  photoFileId: string | null;
  isActive: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AthletePage {
  items: Athlete[];
  /** Всего карточек, подходящих под выборку, без учёта страницы. */
  total: number;
  limit: number;
  offset: number;
}

export interface AthleteStats {
  total: number;
  withPhoto: number;
  withoutPhoto: number;
  /** Активные карточки без даты рождения. */
  withoutBirthDate: number;
}

export type ValidationIssue =
  | 'first_name_required'
  | 'first_name_too_long'
  | 'last_name_required'
  | 'last_name_too_long'
  | 'middle_name_too_long'
  | 'birth_date_format'
  | 'birth_date_invalid'
  | 'birth_date_split_fields'
  | 'external_id_invalid'
  | 'external_id_too_long'
  | 'version_invalid'
  | 'photo_file_id_invalid'
  | 'timestamp_invalid';

/**
 * Ошибки сервиса различаются по причине: отсутствие карточки, конфликт версии,
 * неверный ввод, повтор внешнего ID и состояние архива.
 */
export type AthleteError =
  | { kind: 'invalid_input'; issues: ValidationIssue[] }
  | { kind: 'not_found' }
  | { kind: 'version_conflict'; currentVersion: number | null }
  | { kind: 'duplicate_external_id' }
  | { kind: 'archived' }
  | { kind: 'already_archived' }
  | { kind: 'already_active' };

export type AthleteResult =
  | { ok: true; athlete: Athlete }
  | { ok: false; error: AthleteError };

export interface CreateAthleteInput {
  firstName: string;
  lastName: string;
  middleName?: string | null;
  /**
   * Дата рождения одним полем строго `ДД.ММ`, например `05.02`.
   * Отсутствие поля означает неизвестную дату; год не принимается.
   */
  birthDate?: string | null;
  /** Внешний ID утверждённого реестра: точная строка, без преобразований. */
  externalId?: string | null;
  /** Служебное время UTC; в обычной работе не задаётся. */
  now?: string;
}

/**
 * Частичная правка: отсутствующее поле не меняется, `null` очищает
 * необязательное поле. Дата передаётся целиком в поле `birthDate`;
 * `null` очищает день и месяц вместе.
 */
export interface UpdateAthleteInput {
  id: string;
  expectedVersion: number;
  firstName?: string;
  lastName?: string;
  middleName?: string | null;
  birthDate?: string | null;
  externalId?: string | null;
  now?: string;
}

export interface AthleteVersionInput {
  id: string;
  expectedVersion: number;
  now?: string;
}

export interface SetAthletePhotoInput {
  id: string;
  expectedVersion: number;
  /** Telegram `file_id` самого крупного размера фото. */
  photoFileId: string;
  now?: string;
}

export interface AthletePageInput {
  limit?: number;
  offset?: number;
  /** Архив доступен в явной выборке; по умолчанию выборка только активная. */
  includeArchived?: boolean;
}

export interface AthleteSearchInput extends AthletePageInput {
  query: string;
}

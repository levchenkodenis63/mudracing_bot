import type { AthleteRow } from '../db/athletes';
import type { Athlete } from './types';
import type { AthleteFields } from './validation';

/** Преобразование строки D1 в карточку домена. */
export function toAthlete(row: AthleteRow): Athlete {
  return {
    id: row.id,
    externalId: row.external_id,
    firstName: row.first_name,
    lastName: row.last_name,
    middleName: row.middle_name,
    birthDay: row.birth_day,
    birthMonth: row.birth_month,
    photoFileId: row.photo_file_id,
    isActive: row.is_active === 1,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Поля, которые участвуют в валидации правки. */
export function fieldsFromRow(row: AthleteRow): AthleteFields {
  return {
    firstName: row.first_name,
    lastName: row.last_name,
    middleName: row.middle_name,
    birthDay: row.birth_day,
    birthMonth: row.birth_month,
    externalId: row.external_id,
  };
}

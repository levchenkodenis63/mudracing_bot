/**
 * Публичный интерфейс реестра спортсменов для последующих задач.
 */

export {
  archiveAthlete,
  createAthlete,
  getAthlete,
  getAthleteByExternalId,
  getAthleteStats,
  listArchivedAthletes,
  listAthletes,
  listAthletesWithBirthDate,
  listAthletesWithoutPhoto,
  restoreAthlete,
  searchAthletes,
  setAthletePhoto,
  updateAthlete,
} from './service';

export {
  DEFAULT_PAGE_SIZE,
  MAX_EXTERNAL_ID_LENGTH,
  MAX_NAME_LENGTH,
  MAX_PAGE_SIZE,
  foldText,
  isValidBirthDate,
} from './validation';

export type {
  Athlete,
  AthleteError,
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

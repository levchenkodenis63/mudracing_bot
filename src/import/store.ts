import {
  insertImportCard,
  readImportCard,
  selectImportCards,
  updateImportCard,
  type ImportCardRow,
} from '../db/athlete-import';

/**
 * Минимальный интерфейс хранилища для импорта. Тесты используют тот же
 * D1-адаптер на локальной базе; подмена хранилища не требуется.
 */

export interface ImportCardInsert {
  id: string;
  firstName: string;
  lastName: string;
  middleName: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  now: string;
}

export interface ImportCardUpdate {
  id: string;
  expectedVersion: number;
  firstName: string;
  lastName: string;
  middleName: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  now: string;
}

export interface ImportStore {
  listCards(): Promise<ImportCardRow[]>;
  readCard(id: string): Promise<ImportCardRow | null>;
  insertCard(input: ImportCardInsert): Promise<boolean>;
  updateCard(input: ImportCardUpdate): Promise<number>;
}

export function createD1ImportStore(db: D1Database): ImportStore {
  return {
    listCards: () => selectImportCards(db),
    readCard: (id) => readImportCard(db, id),
    insertCard: (input) => insertImportCard(db, input),
    updateCard: (input) => updateImportCard(db, input),
  };
}

/**
 * Дедупликация Telegram updates.
 * Ключ update_id, маркер владельца обработки, безопасный итог и служебное время.
 * Записи старше окна повторной доставки удаляются ограниченной порцией.
 */

/** Окно хранения: 7 дней, не меньше суток повторной доставки Telegram. */
export const UPDATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Порция очистки за один запуск. */
export const SWEEP_LIMIT = 50;
/** Очистка выполняется на каждом N-м монотонно растущем update_id. */
export const SWEEP_EVERY_UPDATE_IDS = 128;

export const REGISTER_UPDATE_SQL = `
INSERT INTO processed_updates (update_id, owner_token, outcome, created_at)
VALUES (?, ?, ?, ?)
ON CONFLICT (update_id) DO NOTHING
`;

export const RECORD_OUTCOME_SQL = `
UPDATE processed_updates
   SET outcome = ?
 WHERE update_id = ?
   AND owner_token = ?
`;

/**
 * Завершение только что зарегистрированного update: строка принадлежит текущей
 * попытке и ещё не имеет итога.
 */
export const COMPLETE_OWNED_UPDATE_SQL = `
UPDATE processed_updates
   SET outcome = ?
 WHERE update_id = ?
   AND owner_token = ?
   AND outcome = 'pending'
`;

/**
 * Завершение записи, оставшейся без итога после прерванной попытки.
 * Новая попытка забирает владение, чтобы не оставить вечный `pending`.
 */
export const COMPLETE_PENDING_UPDATE_SQL = `
UPDATE processed_updates
   SET owner_token = ?,
       outcome = ?
 WHERE update_id = ?
   AND outcome = 'pending'
`;

export const FIND_UPDATE_SQL = `
SELECT update_id, owner_token, outcome, created_at
  FROM processed_updates
 WHERE update_id = ?
`;

export const SWEEP_UPDATES_SQL = `
DELETE FROM processed_updates
 WHERE update_id IN (
   SELECT update_id
     FROM processed_updates
    WHERE created_at < ?
    ORDER BY created_at
    LIMIT ?
 )
`;

export type UpdateOutcome =
  | 'pending'
  | 'bound'
  | 'access_denied'
  | 'ignored_chat'
  | 'ignored_event'
  | 'callback_ack'
  | 'callback_denied'
  | 'admin_command'
  | 'handled'
  | 'handler_error';

export interface RegisterUpdateInput {
  updateId: string;
  ownerToken: string;
  now: string;
}

/** Регистрация update в общей транзакции с операцией доступа. */
export function registerUpdateStatement(
  db: D1Database,
  input: RegisterUpdateInput,
): D1PreparedStatement {
  return db
    .prepare(REGISTER_UPDATE_SQL)
    .bind(input.updateId, input.ownerToken, 'pending', input.now);
}

/** Итог обработки записывает только владелец маркера. */
export async function recordUpdateOutcome(
  db: D1Database,
  input: { updateId: string; ownerToken: string; outcome: UpdateOutcome },
): Promise<boolean> {
  const result = await db
    .prepare(RECORD_OUTCOME_SQL)
    .bind(input.outcome, input.updateId, input.ownerToken)
    .run();
  return (result.meta?.changes ?? 0) === 1;
}

/** Завершение записи текущей попытки; других строк не затрагивает. */
export function completeOwnedUpdateStatement(
  db: D1Database,
  input: { updateId: string; ownerToken: string; outcome: UpdateOutcome },
): D1PreparedStatement {
  return db
    .prepare(COMPLETE_OWNED_UPDATE_SQL)
    .bind(input.outcome, input.updateId, input.ownerToken);
}

/** Завершение записи, оставшейся `pending` после прерванной попытки. */
export function completePendingUpdateStatement(
  db: D1Database,
  input: { updateId: string; ownerToken: string; outcome: UpdateOutcome },
): D1PreparedStatement {
  return db
    .prepare(COMPLETE_PENDING_UPDATE_SQL)
    .bind(input.ownerToken, input.outcome, input.updateId);
}

export interface ProcessedUpdateRow {
  update_id: string;
  owner_token: string;
  outcome: string;
  created_at: string;
}

/** Читается только таблица технических записей, без списка доступа. */
export async function findProcessedUpdate(
  db: D1Database,
  updateId: string,
): Promise<ProcessedUpdateRow | null> {
  const row = await db.prepare(FIND_UPDATE_SQL).bind(updateId).first<ProcessedUpdateRow>();
  return row ?? null;
}

/** Проверка, пора ли выполнить ограниченную очистку технических записей. */
export function shouldSweep(updateId: string): boolean {
  const value = Number(updateId);
  return Number.isSafeInteger(value) && value > 0 && value % SWEEP_EVERY_UPDATE_IDS === 0;
}

/**
 * Ограниченная очистка: удаляет не более `limit` самых старых записей старше окна хранения.
 * Планировщик в задаче не появляется, поэтому вызов встроен в поток webhook.
 */
export async function sweepProcessedUpdates(
  db: D1Database,
  input: { now: string; retentionMs?: number; limit?: number },
): Promise<number> {
  const retentionMs = input.retentionMs ?? UPDATE_RETENTION_MS;
  const limit = input.limit ?? SWEEP_LIMIT;
  const cutoff = new Date(Date.parse(input.now) - retentionMs).toISOString();
  const result = await db.prepare(SWEEP_UPDATES_SQL).bind(cutoff, limit).run();
  return result.meta?.changes ?? 0;
}

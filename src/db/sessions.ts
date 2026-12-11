/**
 * Сессия диалога бота: одна строка на пользователя со сроком 15 минут.
 * Все запросы параметризованы. Черновик хранится в D1 и в логи не попадает.
 */

export const SESSION_TTL_MS = 15 * 60 * 1000;

export type SessionStep =
  | 'search_query'
  | 'search_results'
  | 'add_last'
  | 'add_first'
  | 'add_middle'
  | 'add_date'
  | 'confirm_athlete'
  | 'edit_choose'
  | 'edit_value'
  | 'confirm_clear_date'
  | 'await_photo'
  | 'confirm_photo';

export interface BotSession {
  userId: string;
  token: string;
  step: SessionStep;
  athleteId: string | null;
  expectedVersion: number | null;
  draft: Record<string, unknown>;
  expiresAt: string;
  updatedAt: string;
}

interface SessionRow {
  user_id: string;
  token: string;
  step: string;
  athlete_id: string | null;
  expected_version: number | null;
  draft: string;
  expires_at: string;
  updated_at: string;
}

const COLUMNS = 'user_id, token, step, athlete_id, expected_version, draft, expires_at, updated_at';

export const FIND_SESSION_SQL = `SELECT ${COLUMNS} FROM bot_sessions WHERE user_id = ?`;

export const PUT_SESSION_SQL = `
INSERT INTO bot_sessions (user_id, token, step, athlete_id, expected_version, draft, expires_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (user_id) DO UPDATE SET
  token = excluded.token,
  step = excluded.step,
  athlete_id = excluded.athlete_id,
  expected_version = excluded.expected_version,
  draft = excluded.draft,
  expires_at = excluded.expires_at,
  updated_at = excluded.updated_at
`;

/** Атомарное «забрать» сессию: действие выполняет только тот, чей DELETE удалил строку. */
export const CLAIM_SESSION_SQL = `
DELETE FROM bot_sessions
 WHERE user_id = ?
   AND token = ?
   AND expires_at > ?
RETURNING ${COLUMNS}
`;

function toSession(row: SessionRow): BotSession {
  let draft: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.draft);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      draft = parsed as Record<string, unknown>;
    }
  } catch {
    draft = {};
  }
  return {
    userId: row.user_id,
    token: row.token,
    step: row.step as SessionStep,
    athleteId: row.athlete_id,
    expectedVersion: row.expected_version,
    draft,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  };
}

/** Читает сессию без проверки срока; срок проверяет `isLive`. */
export async function readSession(db: D1Database, userId: string): Promise<BotSession | null> {
  const row = await db.prepare(FIND_SESSION_SQL).bind(userId).first<SessionRow>();
  return row === null || row === undefined ? null : toSession(row);
}

export function isLive(session: BotSession, now: string): boolean {
  return session.expiresAt > now;
}

export interface PutSessionInput {
  userId: string;
  step: SessionStep;
  now: string;
  athleteId?: string | null;
  expectedVersion?: number | null;
  draft?: Record<string, unknown>;
  /** Явный токен нужен, когда кнопки отправляются до записи сессии. */
  token?: string;
}

export function newSessionToken(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
}

/** Создаёт или заменяет сессию пользователя и возвращает её токен. */
export async function putSession(db: D1Database, input: PutSessionInput): Promise<string> {
  const token = input.token ?? newSessionToken();
  const expiresAt = new Date(Date.parse(input.now) + SESSION_TTL_MS).toISOString();
  await db
    .prepare(PUT_SESSION_SQL)
    .bind(
      input.userId,
      token,
      input.step,
      input.athleteId ?? null,
      input.expectedVersion ?? null,
      JSON.stringify(input.draft ?? {}),
      expiresAt,
      input.now,
    )
    .run();
  return token;
}

/** Забирает живую сессию с совпавшим токеном и удаляет её; иначе `null`. */
export async function claimSession(
  db: D1Database,
  input: { userId: string; token: string; now: string },
): Promise<BotSession | null> {
  const result = await db
    .prepare(CLAIM_SESSION_SQL)
    .bind(input.userId, input.token, input.now)
    .all<SessionRow>();
  const row = result.results?.[0];
  return row === undefined ? null : toSession(row);
}

export async function deleteSession(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM bot_sessions WHERE user_id = ?').bind(userId).run();
}

/**
 * Ограниченная очистка просроченных сессий: не более `limit` самых старых записей.
 * Просроченная сессия уже не исполняется, поэтому удаление не меняет поведение диалога.
 */
export const SWEEP_EXPIRED_SESSIONS_SQL = `
DELETE FROM bot_sessions
 WHERE user_id IN (
   SELECT user_id
     FROM bot_sessions
    WHERE expires_at <= ?
    ORDER BY expires_at
    LIMIT ?
 )
`;

export async function sweepExpiredSessions(
  db: D1Database,
  input: { now: string; limit: number },
): Promise<number> {
  const result = await db
    .prepare(SWEEP_EXPIRED_SESSIONS_SQL)
    .bind(input.now, input.limit)
    .run();
  return result.meta?.changes ?? 0;
}

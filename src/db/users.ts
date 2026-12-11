import type { BotUserRow } from '../bot/types';

/**
 * SQL-операции доступа сотрудников.
 * Все запросы параметризованы, Telegram ID передаётся десятичной строкой.
 */

export const BIND_PRIVATE_CHAT_SQL = `
UPDATE bot_users
   SET private_chat_id = ?,
       updated_at = ?
 WHERE user_id = ?
   AND is_active = 1
   AND (private_chat_id IS NULL OR private_chat_id = ?)
   AND EXISTS (
     SELECT 1
       FROM processed_updates
      WHERE update_id = ?
        AND owner_token = ?
   )
`;

export const FIND_BOT_USER_SQL = `
SELECT user_id, is_active, is_subscribed, private_chat_id
  FROM bot_users
 WHERE user_id = ?
`;

export interface BindPrivateChatInput {
  userId: string;
  chatId: string;
  updateId: string;
  ownerToken: string;
  now: string;
}

/**
 * Привязка личного чата выполняется только победителем регистрации update
 * и только для активного сотрудника: оба условия проверяются в одном запросе.
 * Признак подписки не меняется: её включает оператор.
 */
export function bindPrivateChatStatement(
  db: D1Database,
  input: BindPrivateChatInput,
): D1PreparedStatement {
  return db
    .prepare(BIND_PRIVATE_CHAT_SQL)
    .bind(input.chatId, input.now, input.userId, input.chatId, input.updateId, input.ownerToken);
}

export async function findBotUser(
  db: D1Database,
  userId: string,
): Promise<BotUserRow | null> {
  const row = await db.prepare(FIND_BOT_USER_SQL).bind(userId).first<BotUserRow>();
  return row ?? null;
}

/**
 * Список сотрудников для администратора: порядок по числовому значению ID,
 * поэтому сначала сравнивается длина десятичной строки, затем сама строка.
 */
export const LIST_BOT_USERS_SQL = `
SELECT user_id, is_active, is_subscribed, private_chat_id
  FROM bot_users
 ORDER BY length(user_id), user_id
 LIMIT ?
`;

export const COUNT_BOT_USERS_SQL = `
SELECT COUNT(*) AS total
  FROM bot_users
`;

/** Выдача доступа: существующая запись обновляется, привязка личного чата сохраняется. */
export const GRANT_ACCESS_SQL = `
INSERT INTO bot_users (user_id, is_active, is_subscribed, private_chat_id, created_at, updated_at)
VALUES (?, 1, 1, NULL, ?, ?)
ON CONFLICT (user_id) DO UPDATE
   SET is_active = 1,
       is_subscribed = 1,
       updated_at = excluded.updated_at
`;

/** Отзыв доступа сохраняет запись и привязку личного чата. */
export const REVOKE_ACCESS_SQL = `
UPDATE bot_users
   SET is_active = 0,
       is_subscribed = 0,
       updated_at = ?
 WHERE user_id = ?
`;

/** Управление подпиской касается только указанного поля. */
export const SET_SUBSCRIPTION_SQL = `
UPDATE bot_users
   SET is_subscribed = ?,
       updated_at = ?
 WHERE user_id = ?
`;

export async function listBotUsers(db: D1Database, limit: number): Promise<BotUserRow[]> {
  const result = await db.prepare(LIST_BOT_USERS_SQL).bind(limit).all<BotUserRow>();
  return result.results ?? [];
}

export async function countBotUsers(db: D1Database): Promise<number> {
  const row = await db.prepare(COUNT_BOT_USERS_SQL).first<{ total: number }>();
  return row?.total ?? 0;
}

/** Выдача доступа идемпотентна: повтор команды оставляет то же состояние. */
export async function grantAccess(
  db: D1Database,
  input: { userId: string; now: string },
): Promise<void> {
  await db
    .prepare(GRANT_ACCESS_SQL)
    .bind(input.userId, input.now, input.now)
    .run();
}

/** Возвращает false, если записи нет: отзыв не создаёт новых строк. */
export async function revokeAccess(
  db: D1Database,
  input: { userId: string; now: string },
): Promise<boolean> {
  const result = await db.prepare(REVOKE_ACCESS_SQL).bind(input.now, input.userId).run();
  return (result.meta?.changes ?? 0) === 1;
}

/** Возвращает false, если записи нет. */
export async function setSubscription(
  db: D1Database,
  input: { userId: string; subscribed: 0 | 1; now: string },
): Promise<boolean> {
  const result = await db
    .prepare(SET_SUBSCRIPTION_SQL)
    .bind(input.subscribed, input.now, input.userId)
    .run();
  return (result.meta?.changes ?? 0) === 1;
}

/**
 * Получатели рассылки: активные сотрудники с подпиской и привязанным личным чатом.
 * Порядок детерминированный, чтобы тик с ограниченным бюджетом обходил всех по очереди.
 */
export const MAX_NOTIFICATION_RECIPIENTS = 500;

export const LIST_NOTIFICATION_RECIPIENTS_SQL = `
SELECT user_id, private_chat_id
  FROM bot_users
 WHERE is_active = 1
   AND is_subscribed = 1
   AND private_chat_id IS NOT NULL
 ORDER BY length(user_id), user_id
 LIMIT ?
`;

export interface NotificationRecipient {
  userId: string;
  chatId: string;
}

/** Чат берётся из привязанного личного чата; выборка уже исключает NULL. */
export async function listNotificationRecipients(
  db: D1Database,
  limit: number = MAX_NOTIFICATION_RECIPIENTS,
): Promise<NotificationRecipient[]> {
  const result = await db
    .prepare(LIST_NOTIFICATION_RECIPIENTS_SQL)
    .bind(limit)
    .all<{ user_id: string; private_chat_id: string }>();
  return (result.results ?? []).map((row) => ({
    userId: row.user_id,
    chatId: row.private_chat_id,
  }));
}

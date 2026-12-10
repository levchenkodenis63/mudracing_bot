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

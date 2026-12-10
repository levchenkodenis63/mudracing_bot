import type { TelegramMessage } from './update';
import { findBotUser } from '../db/users';

/**
 * Допуск сообщения к интерфейсу: личный чат, автор — не бот и владелец чата,
 * активный сотрудник с привязкой, совпадающей с этим чатом. Тот же допуск, что у callback.
 */
export async function authorizeMessage(
  db: D1Database,
  message: TelegramMessage,
): Promise<{ userId: string; chatId: string } | null> {
  const author = message.author;
  if (message.chat.type !== 'private' || author === null || author.isBot) {
    return null;
  }
  if (author.id !== message.chat.id) {
    return null;
  }
  const user = await findBotUser(db, author.id);
  if (user === null || user.is_active !== 1 || user.private_chat_id !== message.chat.id) {
    return null;
  }
  return { userId: author.id, chatId: message.chat.id };
}

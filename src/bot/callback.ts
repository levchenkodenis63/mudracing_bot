import type { TelegramCallbackQuery } from './update';
import { findBotUser } from '../db/users';

/**
 * Проверка контекста callback: автор, личный чат исходного сообщения,
 * его привязка к этому автору и известность действия.
 * Бизнес-действия появятся в следующих задачах; здесь проверяется только допуск.
 */

export type CallbackDeniedReason =
  | 'author_missing'
  | 'context_missing'
  | 'not_private_chat'
  | 'author_mismatch'
  | 'unknown_action'
  | 'user_inactive'
  | 'chat_not_bound';

export type CallbackContext =
  | { allowed: true; action: string }
  | { allowed: false; reason: CallbackDeniedReason };

/** Известные действия. В TSK-001 ни одно действие ещё не реализовано. */
export const KNOWN_CALLBACK_ACTIONS: ReadonlySet<string> = new Set<string>();

const CALLBACK_DATA_PATTERN = /^[a-z0-9_]{1,64}$/;

/** callback_data ограничен 1–64 байтами; используется только короткий технический идентификатор. */
export function normalizeCallbackAction(data: string | null): string | null {
  if (typeof data !== 'string' || data.length === 0) {
    return null;
  }
  if (new TextEncoder().encode(data).byteLength > 64) {
    return null;
  }
  const normalized = data.trim();
  return CALLBACK_DATA_PATTERN.test(normalized) ? normalized : null;
}

export interface CallbackContextOptions {
  /** Набор известных действий; в тестах подменяется синтетическим. */
  actions?: ReadonlySet<string>;
}

export async function evaluateCallbackContext(
  db: D1Database,
  query: TelegramCallbackQuery,
  options: CallbackContextOptions = {},
): Promise<CallbackContext> {
  const actions = options.actions ?? KNOWN_CALLBACK_ACTIONS;
  const author = query.author;
  if (author === null || author.isBot) {
    return { allowed: false, reason: 'author_missing' };
  }

  const chat = query.messageChat;
  if (chat === null) {
    return { allowed: false, reason: 'context_missing' };
  }
  if (chat.type !== 'private') {
    return { allowed: false, reason: 'not_private_chat' };
  }
  if (chat.id !== author.id) {
    return { allowed: false, reason: 'author_mismatch' };
  }

  const user = await findBotUser(db, author.id);
  if (user === null || user.is_active !== 1) {
    return { allowed: false, reason: 'user_inactive' };
  }
  if (user.private_chat_id === null || user.private_chat_id !== chat.id) {
    return { allowed: false, reason: 'chat_not_bound' };
  }

  const action = normalizeCallbackAction(query.data);
  if (action === null || !actions.has(action)) {
    return { allowed: false, reason: 'unknown_action' };
  }

  return { allowed: true, action };
}

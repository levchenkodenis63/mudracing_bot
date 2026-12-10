/**
 * Команды администратора и список администраторов из настройки окружения.
 * Права администратора через бота не выдаются: список задаётся `ADMIN_USER_IDS` вне Git.
 * Модуль не работает с Telegram: возвращает текст ответа, отправляет его webhook.
 * Telegram ID не попадает в лог ни в этом модуле, ни у вызывающей стороны.
 */
import {
  countBotUsers,
  findBotUser,
  grantAccess,
  listBotUsers,
  revokeAccess,
  setSubscription,
} from '../db/users';
import type { BotUserRow } from './types';
import { parseTelegramId } from './update';
import {
  ADD_USER_TEXT,
  ADMIN_HELP_TEXT,
  ADMIN_ID_HINT_TEXT,
  DELETE_USER_TEXT,
  SUBSCRIBE_INACTIVE_TEXT,
  SUBSCRIBED_TEXT,
  UNSUBSCRIBED_TEXT,
  USERS_EMPTY_TEXT,
  USERS_TITLE,
  USER_NOT_FOUND_TEXT,
} from './ui';

export type AdminCommand = 'admin' | 'users' | 'adduser' | 'deluser' | 'sub' | 'unsub';

export interface AdminRequest {
  command: AdminCommand;
  /** Аргумент после команды без обрезки; `null`, если аргумента нет. */
  argument: string | null;
}

/** Разбор значения настройки: пробелы допускаются, неверные элементы игнорируются. */
export function parseAdminIds(raw: string | undefined): Set<string> {
  const ids = new Set<string>();
  if (typeof raw !== 'string') {
    return ids;
  }
  for (const part of raw.split(',')) {
    const id = parseTelegramId(part.trim(), 'user');
    if (id !== null) {
      ids.add(id);
    }
  }
  return ids;
}

export function isAdminUser(raw: string | undefined, userId: string): boolean {
  return parseAdminIds(raw).has(userId);
}

const ADMIN_COMMAND_PATTERN =
  /^\/(admin|users|adduser|deluser|sub|unsub)(?:@[A-Za-z][A-Za-z0-9_]{2,})?(?:\s+([\s\S]*))?$/;

/** Узнаёт только административные команды; прочий текст остаётся обычным сообщением. */
export function parseAdminCommand(text: string | null): AdminRequest | null {
  if (typeof text !== 'string') {
    return null;
  }
  const match = ADMIN_COMMAND_PATTERN.exec(text.trim());
  if (match === null) {
    return null;
  }
  const command = match[1] as AdminCommand;
  const argument = match[2] === undefined ? null : match[2];
  return { command, argument };
}

/** Аргумент команды должен быть корректным Telegram ID пользователя. */
export function parseAdminArgument(argument: string | null): string | null {
  if (argument === null) {
    return null;
  }
  return parseTelegramId(argument.trim(), 'user');
}

function yesNo(value: boolean): string {
  return value ? 'да' : 'нет';
}

export function userLine(row: BotUserRow): string {
  return [
    row.user_id,
    `доступ: ${yesNo(row.is_active === 1)}`,
    `подписка: ${yesNo(row.is_subscribed === 1)}`,
    `чат: ${yesNo(row.private_chat_id !== null)}`,
  ].join(' · ');
}

/** Не более `limit` строк; остаток сводится в «…и ещё N». */
export function usersText(rows: BotUserRow[], total: number): string {
  if (total === 0) {
    return USERS_EMPTY_TEXT;
  }
  const lines = [USERS_TITLE, ...rows.map(userLine)];
  const rest = total - rows.length;
  if (rest > 0) {
    lines.push(`…и ещё ${rest}`);
  }
  return lines.join('\n');
}

export const USERS_LIMIT = 100;

export interface AdminContext {
  db: D1Database;
  now: string;
}

async function runUsers(ctx: AdminContext): Promise<string> {
  const rows = await listBotUsers(ctx.db, USERS_LIMIT);
  const total = await countBotUsers(ctx.db);
  return usersText(rows, total);
}

async function runAddUser(ctx: AdminContext, argument: string | null): Promise<string> {
  const userId = parseAdminArgument(argument);
  if (userId === null) {
    return ADMIN_ID_HINT_TEXT;
  }
  await grantAccess(ctx.db, { userId, now: ctx.now });
  return ADD_USER_TEXT;
}

async function runDeleteUser(ctx: AdminContext, argument: string | null): Promise<string> {
  const userId = parseAdminArgument(argument);
  if (userId === null) {
    return ADMIN_ID_HINT_TEXT;
  }
  const revoked = await revokeAccess(ctx.db, { userId, now: ctx.now });
  return revoked ? DELETE_USER_TEXT : USER_NOT_FOUND_TEXT;
}

async function runSubscribe(ctx: AdminContext, argument: string | null): Promise<string> {
  const userId = parseAdminArgument(argument);
  if (userId === null) {
    return ADMIN_ID_HINT_TEXT;
  }
  const user = await findBotUser(ctx.db, userId);
  if (user === null) {
    return USER_NOT_FOUND_TEXT;
  }
  if (user.is_active !== 1) {
    return SUBSCRIBE_INACTIVE_TEXT;
  }
  await setSubscription(ctx.db, { userId, subscribed: 1, now: ctx.now });
  return SUBSCRIBED_TEXT;
}

async function runUnsubscribe(ctx: AdminContext, argument: string | null): Promise<string> {
  const userId = parseAdminArgument(argument);
  if (userId === null) {
    return ADMIN_ID_HINT_TEXT;
  }
  const changed = await setSubscription(ctx.db, { userId, subscribed: 0, now: ctx.now });
  return changed ? UNSUBSCRIBED_TEXT : USER_NOT_FOUND_TEXT;
}

/**
 * Выполняет команду администратора и возвращает текст ответа.
 * Сбой D1 пробрасывается: webhook отвечает текстом временной ошибки,
 * запись при этом не повторяется.
 */
export async function runAdminCommand(
  ctx: AdminContext,
  request: AdminRequest,
): Promise<string> {
  switch (request.command) {
    case 'admin':
      return ADMIN_HELP_TEXT;
    case 'users':
      return runUsers(ctx);
    case 'adduser':
      return runAddUser(ctx, request.argument);
    case 'deluser':
      return runDeleteUser(ctx, request.argument);
    case 'sub':
      return runSubscribe(ctx, request.argument);
    case 'unsub':
      return runUnsubscribe(ctx, request.argument);
  }
}

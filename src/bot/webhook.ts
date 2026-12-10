import type { Env } from './types';
import { authorizeMessage } from './access';
import { isAdminUser, parseAdminCommand, runAdminCommand, type AdminRequest } from './admins';
import { evaluateCallbackContext, parseCallbackData } from './callback';
import { handleCallback as runCallback, handleMessage as runMessage, type HandlerContext } from './handlers';
import { logOutcome } from './log';
import {
  isWellFormedBotToken,
  isWellFormedWebhookSecret,
  readLimitedBody,
  timingSafeEqual,
} from './security';
import { createTelegramClient, type TelegramClient } from './telegram';
import { isStartCommand, parseUpdate, resolvePrivateChatAuthor } from './update';
import { bindPrivateChatStatement } from '../db/users';
import {
  completeOwnedUpdateStatement,
  completePendingUpdateStatement,
  findProcessedUpdate,
  recordUpdateOutcome,
  registerUpdateStatement,
  shouldSweep,
  sweepProcessedUpdates,
  type ProcessedUpdateRow,
  type UpdateOutcome,
} from '../db/updates';

export const WEBHOOK_PATH = '/telegram/webhook';
export const SECRET_HEADER = 'X-Telegram-Bot-Api-Secret-Token';
/** Практический предел для update: текст, кнопка и метаданные укладываются с запасом. */
export const MAX_UPDATE_BYTES = 64 * 1024;

import {
  ACCESS_CLOSED_TEXT,
  MENU_KEYBOARD,
  START_CONFIRMATION_TEXT,
  TEMP_ERROR_TEXT,
  accessClosedWithIdText,
} from './ui';

export { ACCESS_CLOSED_TEXT, START_CONFIRMATION_TEXT };

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

const ACCEPTED = (): Response => jsonResponse(200, { ok: true });
const UNAUTHORIZED = (): Response => jsonResponse(401, { ok: false, error: 'unauthorized' });
const BAD_REQUEST = (): Response => jsonResponse(400, { ok: false, error: 'bad_request' });
const TOO_LARGE = (): Response => jsonResponse(413, { ok: false, error: 'too_large' });
const NOT_CONFIGURED = (): Response => jsonResponse(503, { ok: false, error: 'unavailable' });
const SERVER_ERROR = (): Response => jsonResponse(500, { ok: false, error: 'error' });

interface UpdateContext {
  env: Env;
  client: TelegramClient;
  updateId: string;
  ownerToken: string;
  now: string;
}

function isRegistered(result: D1Result | undefined): boolean {
  return (result?.meta?.changes ?? 0) === 1;
}

/** Итог обработки — служебная запись; её сбой не меняет ответ Telegram. */
async function finish(env: Env, updateId: string, ownerToken: string, outcome: UpdateOutcome) {
  try {
    await recordUpdateOutcome(env.DB, { updateId, ownerToken, outcome });
  } catch {
    // Запись итога не влияет на уже зафиксированную операцию.
  }
}

async function trySweep(env: Env, updateId: string, now: string): Promise<void> {
  if (!shouldSweep(updateId)) {
    return;
  }
  try {
    await sweepProcessedUpdates(env.DB, { now });
  } catch {
    // Ограниченная очистка технических записей не влияет на ответ Telegram.
  }
}

type IncomingMessage = NonNullable<import('./update').TelegramUpdate['message']>;

function handlerContext(
  context: UpdateContext,
  access: { userId: string; chatId: string },
): HandlerContext {
  return {
    db: context.env.DB,
    client: context.client,
    chatId: access.chatId,
    userId: access.userId,
    now: context.now,
    timeZone: context.env.APP_TIMEZONE,
  };
}

/** Сообщение, кроме `/start`: интерфейс реестра только для допущенного сотрудника. */
async function handleInterfaceMessage(
  context: UpdateContext,
  message: IncomingMessage,
): Promise<Response> {
  const { env, client, updateId, ownerToken, now } = context;

  // Допуск читается до регистрации: временный сбой чтения не оставляет маркер update.
  let access: { userId: string; chatId: string } | null;
  try {
    access = await authorizeMessage(env.DB, message);
  } catch {
    logOutcome('db_error');
    return SERVER_ERROR();
  }

  let results: D1Result[];
  try {
    results = await env.DB.batch([registerUpdateStatement(env.DB, { updateId, ownerToken, now })]);
  } catch {
    logOutcome('db_error');
    return SERVER_ERROR();
  }
  if (!isRegistered(results[0])) {
    logOutcome('duplicate');
    return ACCEPTED();
  }
  await trySweep(env, updateId, now);

  if (access === null) {
    // Команда в личном чате получает нейтральный отказ; остальное игнорируется без данных.
    const command =
      message.chat.type === 'private' && (message.text ?? '').trimStart().startsWith('/');
    if (command) {
      const reply = await client.sendMessage({ chatId: message.chat.id, text: ACCESS_CLOSED_TEXT });
      if (!reply.ok) {
        logOutcome('reply_failed');
      }
    }
    logOutcome(command ? 'access_denied' : 'ignored_event');
    await finish(env, updateId, ownerToken, command ? 'access_denied' : 'ignored_event');
    return ACCEPTED();
  }

  try {
    await runMessage(handlerContext(context, access), message);
    logOutcome('handled');
    await finish(env, updateId, ownerToken, 'handled');
  } catch {
    logOutcome('handler_error');
    await finish(env, updateId, ownerToken, 'handler_error');
    const reply = await client.sendMessage({ chatId: access.chatId, text: TEMP_ERROR_TEXT });
    if (!reply.ok) {
      logOutcome('reply_failed');
    }
  }
  return ACCEPTED();
}

/**
 * Команда администратора: регистрация update до записи, затем операция.
 * Список администраторов берётся из окружения, поэтому чтения до регистрации нет.
 * Сбой D1 после регистрации даёт текст временной ошибки без повторной записи.
 */
async function handleAdminMessage(
  context: UpdateContext,
  chatId: string,
  request: AdminRequest,
): Promise<Response> {
  const { env, client, updateId, ownerToken, now } = context;

  let results: D1Result[];
  try {
    results = await env.DB.batch([registerUpdateStatement(env.DB, { updateId, ownerToken, now })]);
  } catch {
    logOutcome('db_error');
    return SERVER_ERROR();
  }
  if (!isRegistered(results[0])) {
    logOutcome('duplicate');
    return ACCEPTED();
  }
  await trySweep(env, updateId, now);

  let text: string;
  try {
    text = await runAdminCommand({ db: env.DB, now }, request);
  } catch {
    logOutcome('handler_error');
    await finish(env, updateId, ownerToken, 'handler_error');
    const reply = await client.sendMessage({ chatId, text: TEMP_ERROR_TEXT });
    if (!reply.ok) {
      logOutcome('reply_failed');
    }
    return ACCEPTED();
  }

  const reply = await client.sendMessage({ chatId, text });
  if (!reply.ok) {
    logOutcome('reply_failed');
  }
  logOutcome('admin_command');
  await finish(env, updateId, ownerToken, 'admin_command');
  return ACCEPTED();
}

async function handleMessage(
  context: UpdateContext,
  message: IncomingMessage,
): Promise<Response> {
  const { env, client, updateId, ownerToken, now } = context;
  const start = isStartCommand(message.text);
  if (!start) {
    // Административные команды принимаются только от администратора в его личном чате.
    // Для остальных они остаются неизвестной командой по правилам TSK-004.
    const adminRequest = parseAdminCommand(message.text);
    if (adminRequest !== null) {
      const author = resolvePrivateChatAuthor(message);
      if (author !== null && isAdminUser(env.ADMIN_USER_IDS, author.userId)) {
        return handleAdminMessage(context, author.chatId, adminRequest);
      }
    }
    return handleInterfaceMessage(context, message);
  }
  const author = resolvePrivateChatAuthor(message);

  const statements = [registerUpdateStatement(env.DB, { updateId, ownerToken, now })];
  if (author !== null) {
    statements.push(
      bindPrivateChatStatement(env.DB, {
        userId: author.userId,
        chatId: author.chatId,
        updateId,
        ownerToken,
        now,
      }),
    );
  }

  let results: D1Result[];
  try {
    results = await env.DB.batch(statements);
  } catch {
    logOutcome('db_error');
    return SERVER_ERROR();
  }

  if (!isRegistered(results[0])) {
    logOutcome('duplicate');
    return ACCEPTED();
  }

  await trySweep(env, updateId, now);

  if (author === null) {
    const outcome: UpdateOutcome = start ? 'ignored_chat' : 'ignored_event';
    logOutcome(start ? 'ignored_chat' : 'ignored_event');
    await finish(env, updateId, ownerToken, outcome);
    return ACCEPTED();
  }

  const bound = (results[1]?.meta?.changes ?? 0) === 1;
  const reply = await client.sendMessage(
    bound
      ? { chatId: author.chatId, text: START_CONFIRMATION_TEXT, keyboard: MENU_KEYBOARD }
      : { chatId: author.chatId, text: accessClosedWithIdText(author.userId) },
  );
  if (!reply.ok) {
    logOutcome('reply_failed');
  }

  logOutcome(bound ? 'accepted' : 'access_denied');
  await finish(env, updateId, ownerToken, bound ? 'bound' : 'access_denied');
  return ACCEPTED();
}

async function handleCallback(
  context: UpdateContext,
  query: NonNullable<import('./update').TelegramUpdate['callbackQuery']>,
): Promise<Response> {
  const { env, client, updateId, ownerToken, now } = context;

  // 1. Завершённая обработка распознаётся по технической записи, без чтения списка доступа.
  //    Повтор уже обработанного callback не зависит от доступности allowlist.
  let existing: ProcessedUpdateRow | null;
  try {
    existing = await findProcessedUpdate(env.DB, updateId);
  } catch {
    logOutcome('db_error');
    return SERVER_ERROR();
  }

  if (existing !== null && existing.outcome !== 'pending') {
    logOutcome('duplicate');
    const repeated = await client.answerCallbackQuery({ callbackQueryId: query.id });
    if (!repeated.ok) {
      logOutcome('reply_failed');
    }
    return ACCEPTED();
  }

  // 2. Проверка контекста до любой записи: временный сбой чтения не оставляет маркер,
  //    поэтому повтор того же update пройдёт проверку заново.
  let allowed = false;
  try {
    const evaluation = await evaluateCallbackContext(env.DB, query);
    allowed = evaluation.allowed && parseCallbackData(query.data) !== null;
  } catch {
    logOutcome('db_error');
    return SERVER_ERROR();
  }

  // 3. Регистрация и итог фиксируются одной транзакцией: маркер получает только победитель.
  const outcome: UpdateOutcome = allowed ? 'callback_ack' : 'callback_denied';
  let results: D1Result[];
  try {
    results = await env.DB.batch([
      registerUpdateStatement(env.DB, { updateId, ownerToken, now }),
      completeOwnedUpdateStatement(env.DB, { updateId, ownerToken, outcome }),
      completePendingUpdateStatement(env.DB, { updateId, ownerToken, outcome }),
    ]);
  } catch {
    logOutcome('db_error');
    return SERVER_ERROR();
  }

  const won =
    isRegistered(results[0]) || isRegistered(results[1]) || isRegistered(results[2]);

  if (!won) {
    // Параллельная попытка уже зафиксировала этот update.
    logOutcome('duplicate');
    const repeated = await client.answerCallbackQuery({ callbackQueryId: query.id });
    if (!repeated.ok) {
      logOutcome('reply_failed');
    }
    return ACCEPTED();
  }

  await trySweep(env, updateId, now);

  // При отказе подтверждение техническое и не раскрывает данных.
  const command = allowed ? parseCallbackData(query.data) : null;
  const chat = query.messageChat;
  let ackText: string | undefined;
  let failed = false;
  if (command !== null && chat !== null) {
    try {
      ackText = await runCallback(handlerContext(context, { userId: chat.id, chatId: chat.id }), command);
    } catch {
      failed = true;
    }
  }

  const ack = await client.answerCallbackQuery(
    ackText === undefined ? { callbackQueryId: query.id } : { callbackQueryId: query.id, text: ackText },
  );
  if (!ack.ok) {
    logOutcome('reply_failed');
  }

  if (failed) {
    logOutcome('handler_error');
    await finish(env, updateId, ownerToken, 'handler_error');
    if (chat !== null) {
      const reply = await client.sendMessage({ chatId: chat.id, text: TEMP_ERROR_TEXT });
      if (!reply.ok) {
        logOutcome('reply_failed');
      }
    }
    return ACCEPTED();
  }
  logOutcome(allowed ? 'callback_ack' : 'callback_denied');
  return ACCEPTED();
}

/**
 * Приём Telegram webhook.
 * Порядок: конфигурация → секретный заголовок → ограниченное тело → валидация формы →
 * транзакционная регистрация update с операцией доступа → ответ Bot API после фиксации.
 */
export async function handleTelegramWebhook(request: Request, env: Env): Promise<Response> {
  const token = env.TELEGRAM_BOT_TOKEN;
  const secret = env.TELEGRAM_WEBHOOK_SECRET;

  if (!isWellFormedBotToken(token) || !isWellFormedWebhookSecret(secret)) {
    logOutcome('not_configured');
    return NOT_CONFIGURED();
  }

  const provided = request.headers.get(SECRET_HEADER);
  if (provided === null || !timingSafeEqual(provided, secret)) {
    logOutcome('bad_secret');
    return UNAUTHORIZED();
  }

  const body = await readLimitedBody(request, MAX_UPDATE_BYTES);
  if (body.status === 'too_large') {
    logOutcome('too_large');
    return TOO_LARGE();
  }
  if (body.status === 'unreadable') {
    logOutcome('bad_request');
    return BAD_REQUEST();
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(new TextDecoder().decode(body.bytes));
  } catch {
    logOutcome('bad_request');
    return BAD_REQUEST();
  }

  const parsed = parseUpdate(parsedBody);
  if (parsed.status === 'invalid') {
    logOutcome('bad_request');
    return BAD_REQUEST();
  }
  if (parsed.status === 'unsupported_event') {
    logOutcome('ignored_event');
    return ACCEPTED();
  }

  const context: UpdateContext = {
    env,
    client: createTelegramClient({ token }),
    updateId: parsed.update.updateId,
    ownerToken: crypto.randomUUID(),
    now: new Date().toISOString(),
  };

  if (parsed.update.message !== null) {
    return handleMessage(context, parsed.update.message);
  }
  if (parsed.update.callbackQuery !== null) {
    return handleCallback(context, parsed.update.callbackQuery);
  }

  logOutcome('ignored_event');
  return ACCEPTED();
}

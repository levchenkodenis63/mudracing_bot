import type { Env } from './types';
import { evaluateCallbackContext } from './callback';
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

export const ACCESS_CLOSED_TEXT =
  'Доступ закрыт. Обратитесь к ответственному сотруднику комитета';
export const START_CONFIRMATION_TEXT =
  'Доступ подтверждён. Личный чат привязан к сотруднику. Меню появится в следующей версии бота.';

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

async function handleMessage(
  context: UpdateContext,
  message: NonNullable<import('./update').TelegramUpdate['message']>,
): Promise<Response> {
  const { env, client, updateId, ownerToken, now } = context;
  const start = isStartCommand(message.text);
  const author = start ? resolvePrivateChatAuthor(message) : null;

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
  const reply = await client.sendMessage({
    chatId: author.chatId,
    text: bound ? START_CONFIRMATION_TEXT : ACCESS_CLOSED_TEXT,
  });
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
    allowed = evaluation.allowed;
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

  // Техническое подтверждение не раскрывает данных ни при допуске, ни при отказе.
  const ack = await client.answerCallbackQuery({ callbackQueryId: query.id });
  if (!ack.ok) {
    logOutcome('reply_failed');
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

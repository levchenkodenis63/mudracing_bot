import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateCallbackContext, normalizeCallbackAction } from '../src/bot/callback';
import type { TelegramCallbackQuery } from '../src/bot/update';
import type { Env } from '../src/bot/types';
import { handleTelegramWebhook, SECRET_HEADER } from '../src/bot/webhook';
import {
  callbackUpdate,
  countRows,
  insertProcessedUpdate,
  isoDaysAgo,
  postUpdate,
  readUpdate,
  readUser,
  seedUser,
  stubTelegram,
  type TelegramStub,
} from './helpers';

const BOT_TOKEN = '000000:synthetic-test-token';
const WEBHOOK_SECRET = 'synthetic_test_webhook_secret';
const WEBHOOK_URL = 'https://bot.test/telegram/webhook';

/**
 * D1, у которой чтение allowlist временно падает заданное число раз.
 * Остальные запросы уходят в настоящую локальную D1.
 */
function flakyAllowlistDb(failures: number): D1Database {
  let remaining = failures;
  return {
    prepare(sql: string) {
      if (remaining > 0 && sql.includes('FROM bot_users')) {
        remaining -= 1;
        return {
          bind: () => ({
            first: async () => {
              throw new Error('synthetic allowlist read failure');
            },
          }),
        } as unknown as D1PreparedStatement;
      }
      return env.DB.prepare(sql);
    },
    batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
  } as unknown as D1Database;
}

/**
 * D1, у которой недоступна только таблица `bot_users`.
 * Технические записи `processed_updates` остаются рабочими.
 */
function allowlistOutageDb(): { db: D1Database; allowlistReads: () => number } {
  let reads = 0;
  const db = {
    prepare(sql: string) {
      if (sql.includes('FROM bot_users')) {
        reads += 1;
        throw new Error('synthetic allowlist unavailable');
      }
      return env.DB.prepare(sql);
    },
    batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements),
  } as unknown as D1Database;
  return { db, allowlistReads: () => reads };
}

function callbackRequest(update: unknown): Request {
  return new Request(WEBHOOK_URL, {
    method: 'POST',
    headers: { [SECRET_HEADER]: WEBHOOK_SECRET, 'content-type': 'application/json' },
    body: JSON.stringify(update),
  });
}

function query(overrides: Partial<TelegramCallbackQuery> = {}): TelegramCallbackQuery {
  return {
    id: 'synthetic-callback-1',
    author: { id: '7000600001', isBot: false },
    messageChat: { id: '7000600001', type: 'private' },
    data: 'open_card',
    ...overrides,
  };
}

const SYNTHETIC_ACTIONS = new Set(['open_card']);

describe('K4. Проверка контекста callback', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
    void telegram;
  });

  afterEach(() => {
    telegram.restore();
  });

  it('допускает активного привязанного автора с известным действием', async () => {
    await seedUser({ userId: '7000600001', isActive: true, privateChatId: '7000600001' });
    const result = await evaluateCallbackContext(env.DB, query(), { actions: SYNTHETIC_ACTIONS });
    expect(result).toEqual({ allowed: true, action: 'open_card' });
  });

  it('отклоняет callback без автора', async () => {
    const result = await evaluateCallbackContext(env.DB, query({ author: null }), {
      actions: SYNTHETIC_ACTIONS,
    });
    expect(result).toEqual({ allowed: false, reason: 'author_missing' });
  });

  it('отклоняет callback от бота', async () => {
    const result = await evaluateCallbackContext(
      env.DB,
      query({ author: { id: '7000600001', isBot: true } }),
      { actions: SYNTHETIC_ACTIONS },
    );
    expect(result).toEqual({ allowed: false, reason: 'author_missing' });
  });

  it('отклоняет callback без сообщения-контекста', async () => {
    const result = await evaluateCallbackContext(env.DB, query({ messageChat: null }), {
      actions: SYNTHETIC_ACTIONS,
    });
    expect(result).toEqual({ allowed: false, reason: 'context_missing' });
  });

  it('отклоняет callback из группового чата', async () => {
    await seedUser({ userId: '7000600001', isActive: true, privateChatId: '7000600001' });
    const result = await evaluateCallbackContext(
      env.DB,
      query({ messageChat: { id: '-1002000000001', type: 'group' } }),
      { actions: SYNTHETIC_ACTIONS },
    );
    expect(result).toEqual({ allowed: false, reason: 'not_private_chat' });
  });

  it('отклоняет чужой личный чат', async () => {
    await seedUser({ userId: '7000600001', isActive: true, privateChatId: '7000600001' });
    const result = await evaluateCallbackContext(
      env.DB,
      query({ messageChat: { id: '7000600002', type: 'private' } }),
      { actions: SYNTHETIC_ACTIONS },
    );
    expect(result).toEqual({ allowed: false, reason: 'author_mismatch' });
  });

  it('отклоняет неизвестного пользователя', async () => {
    const result = await evaluateCallbackContext(env.DB, query(), {
      actions: SYNTHETIC_ACTIONS,
    });
    expect(result).toEqual({ allowed: false, reason: 'user_inactive' });
  });

  it('отклоняет отключённого пользователя', async () => {
    await seedUser({
      userId: '7000600001',
      isActive: false,
      privateChatId: '7000600001',
    });
    const result = await evaluateCallbackContext(env.DB, query(), {
      actions: SYNTHETIC_ACTIONS,
    });
    expect(result).toEqual({ allowed: false, reason: 'user_inactive' });
  });

  it('отклоняет активного пользователя без привязки чата', async () => {
    await seedUser({ userId: '7000600001', isActive: true, privateChatId: null });
    const result = await evaluateCallbackContext(env.DB, query(), {
      actions: SYNTHETIC_ACTIONS,
    });
    expect(result).toEqual({ allowed: false, reason: 'chat_not_bound' });
  });

  it('отклоняет привязку к другому чату', async () => {
    await seedUser({ userId: '7000600001', isActive: true, privateChatId: '7000600009' });
    const result = await evaluateCallbackContext(env.DB, query(), {
      actions: SYNTHETIC_ACTIONS,
    });
    expect(result).toEqual({ allowed: false, reason: 'chat_not_bound' });
  });

  it('отклоняет неизвестное действие', async () => {
    await seedUser({ userId: '7000600001', isActive: true, privateChatId: '7000600001' });
    const result = await evaluateCallbackContext(env.DB, query({ data: 'drop_table' }), {
      actions: SYNTHETIC_ACTIONS,
    });
    expect(result).toEqual({ allowed: false, reason: 'unknown_action' });
  });

  it('отклоняет действие без данных и слишком длинное', async () => {
    await seedUser({ userId: '7000600001', isActive: true, privateChatId: '7000600001' });
    const empty = await evaluateCallbackContext(env.DB, query({ data: null }), {
      actions: SYNTHETIC_ACTIONS,
    });
    const long = await evaluateCallbackContext(
      env.DB,
      query({ data: 'a'.repeat(65) }),
      { actions: SYNTHETIC_ACTIONS },
    );
    expect(empty).toEqual({ allowed: false, reason: 'unknown_action' });
    expect(long).toEqual({ allowed: false, reason: 'unknown_action' });
  });

  it('по умолчанию не знает ни одного действия', async () => {
    expect(normalizeCallbackAction('open_card')).toBe('open_card');
    expect(normalizeCallbackAction('Open Card')).toBeNull();
    expect(normalizeCallbackAction(null)).toBeNull();
  });
});

describe('K4. Callback через webhook', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('отвечает технически без текста и не раскрывает данные', async () => {
    await seedUser({ userId: '7000600011', isActive: true, privateChatId: '7000600011' });

    const response = await postUpdate(
      callbackUpdate({ updateId: 4001, userId: '7000600011', data: 'open_card' }),
    );

    expect(response.status).toBe(200);
    expect(telegram.methods()).toEqual(['answerCallbackQuery']);
    expect(telegram.calls[0]?.payload?.text).toBeUndefined();
    expect(telegram.calls[0]?.payload?.url).toBeUndefined();
    expect(response.headers.get('content-type')).toContain('application/json');
  });

  it('не меняет данные реестра и привязку при неизвестном действии', async () => {
    await seedUser({ userId: '7000600012', isActive: true, privateChatId: '7000600012' });
    const before = await readUser('7000600012');

    await postUpdate(
      callbackUpdate({ updateId: 4002, userId: '7000600012', data: 'delete_all' }),
    );

    expect(await readUser('7000600012')).toEqual(before);
    expect((await readUpdate('4002'))?.outcome).toBe('callback_denied');
    expect(await countRows('processed_updates')).toBe(1);
  });

  it('отклоняет callback от отключённого пользователя', async () => {
    await seedUser({
      userId: '7000600013',
      isActive: false,
      privateChatId: '7000600013',
    });

    const response = await postUpdate(
      callbackUpdate({ updateId: 4003, userId: '7000600013', data: 'open_card' }),
    );

    expect(response.status).toBe(200);
    expect(telegram.calls[0]?.payload?.text).toBeUndefined();
  });
});

describe('K4-K5. Временный сбой проверки контекста callback', () => {
  let telegram: TelegramStub;
  const ACTIVE_USER = '7000600021';

  beforeEach(async () => {
    telegram = stubTelegram();
    await seedUser({ userId: ACTIVE_USER, isActive: true, privateChatId: ACTIVE_USER });
  });

  afterEach(() => {
    telegram.restore();
  });

  it('не регистрирует update при сбое чтения и повторяет проверку после восстановления', async () => {
    const update = callbackUpdate({ updateId: 4010, userId: ACTIVE_USER, data: 'open_card' });

    // Первая попытка: чтение allowlist временно недоступно.
    const failed = await handleTelegramWebhook(
      callbackRequest(update),
      {
        DB: flakyAllowlistDb(1),
        TELEGRAM_BOT_TOKEN: BOT_TOKEN,
        TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
      } satisfies Env,
    );

    expect(failed.status).toBe(500);
    // Маркер не зафиксирован: повтор не должен попасть в ветку дубликата.
    expect(await readUpdate('4010')).toBeNull();
    expect(await countRows('processed_updates')).toBe(0);
    expect(telegram.calls).toHaveLength(0);

    // Повтор после восстановления D1 проходит проверку контекста и завершает обработку.
    const retried = await postUpdate(update);

    expect(retried.status).toBe(200);
    expect(await countRows('processed_updates')).toBe(1);
    expect((await readUpdate('4010'))?.outcome).toBe('callback_denied');
    expect(telegram.methods()).toEqual(['answerCallbackQuery']);
    expect(telegram.calls[0]?.payload?.text).toBeUndefined();
    expect((await readUser(ACTIVE_USER))?.private_chat_id).toBe(ACTIVE_USER);

    // Дедупликация сохраняется: третий одинаковый callback не создаёт новую запись.
    const repeated = await postUpdate(update);

    expect(repeated.status).toBe(200);
    expect(await countRows('processed_updates')).toBe(1);
    expect(telegram.methods()).toEqual(['answerCallbackQuery', 'answerCallbackQuery']);
    expect(telegram.calls[1]?.payload?.text).toBeUndefined();
  });

  it('успешная проверка контекста после восстановления фиксирует итог', async () => {
    const update = callbackUpdate({ updateId: 4011, userId: ACTIVE_USER, data: 'open_card' });

    await handleTelegramWebhook(callbackRequest(update), {
      DB: flakyAllowlistDb(1),
      TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    } satisfies Env);
    const failed = await handleTelegramWebhook(callbackRequest(update), {
      DB: flakyAllowlistDb(0),
      TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    } satisfies Env);

    expect(failed.status).toBe(200);
    expect((await readUpdate('4011'))?.outcome).toBe('callback_denied');
    expect(telegram.calls).toHaveLength(1);
  });

  it('повтор уже обработанного callback не читает список доступа при его недоступности', async () => {
    const update = callbackUpdate({ updateId: 4020, userId: ACTIVE_USER, data: 'open_card' });

    // Первая обработка проходит целиком через HTTP-маршрут Worker и локальную D1.
    const first = await postUpdate(update);
    expect(first.status).toBe(200);
    expect(telegram.methods()).toEqual(['answerCallbackQuery']);
    expect(await countRows('processed_updates')).toBe(1);

    const recorded = await readUpdate('4020');
    expect(recorded?.outcome).toBe('callback_denied');

    // Отказ только чтения списка доступа: технические записи остаются доступными.
    const outage = allowlistOutageDb();
    const repeated = await handleTelegramWebhook(callbackRequest(update), {
      DB: outage.db,
      TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    } satisfies Env);

    expect(repeated.status).toBe(200);
    // Список доступа не читался, защищённая операция не повторялась.
    expect(outage.allowlistReads()).toBe(0);
    // Ровно одно техническое подтверждение на повтор, без текста и данных.
    expect(telegram.methods()).toEqual(['answerCallbackQuery', 'answerCallbackQuery']);
    expect(telegram.calls[1]?.payload?.text).toBeUndefined();
    expect(telegram.calls[1]?.payload?.url).toBeUndefined();
    // Запись update не изменилась и не появилась вторая.
    expect(await readUpdate('4020')).toEqual(recorded);
    expect(await countRows('processed_updates')).toBe(1);
    expect((await readUser(ACTIVE_USER))?.private_chat_id).toBe(ACTIVE_USER);
  });

  it('прерванная попытка с маркером pending завершается повтором', async () => {
    await insertProcessedUpdate({
      updateId: '4021',
      ownerToken: 'token-of-interrupted-attempt',
      outcome: 'pending',
      createdAt: isoDaysAgo(0),
    });

    const response = await postUpdate(
      callbackUpdate({ updateId: 4021, userId: ACTIVE_USER, data: 'open_card' }),
    );

    expect(response.status).toBe(200);
    expect(await countRows('processed_updates')).toBe(1);
    expect((await readUpdate('4021'))?.outcome).toBe('callback_denied');
    expect(telegram.methods()).toEqual(['answerCallbackQuery']);
  });
});

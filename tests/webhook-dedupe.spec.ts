import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/bot/types';
import { handleTelegramWebhook, SECRET_HEADER } from '../src/bot/webhook';
import {
  countRows,
  insertProcessedUpdate,
  isoDaysAgo,
  privateStartUpdate,
  postUpdate,
  readUpdate,
  readUser,
  seedUser,
  setUserActive,
  stubTelegram,
  type TelegramStub,
} from './helpers';

describe('K5. Повторы и конкуренция', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('два конкурентных одинаковых update дают одну привязку и один ответ', async () => {
    await seedUser({ userId: '7000500001', isActive: true });
    const update = privateStartUpdate({ updateId: 3001, userId: 7000500001 });

    const [first, second] = await Promise.all([postUpdate(update), postUpdate(update)]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(telegram.methods()).toEqual(['sendMessage']);
    expect(await countRows('processed_updates')).toBe(1);
    expect((await readUser('7000500001'))?.private_chat_id).toBe('7000500001');
  });

  it('последовательный повтор не меняет состояние и не отвечает повторно', async () => {
    await seedUser({ userId: '7000500002', isActive: true });
    const update = privateStartUpdate({ updateId: 3002, userId: 7000500002 });

    await postUpdate(update);
    const before = await readUser('7000500002');
    const repeat = await postUpdate(update);

    expect(repeat.status).toBe(200);
    expect(telegram.methods()).toEqual(['sendMessage']);
    expect(await readUser('7000500002')).toEqual(before);
    expect(await countRows('processed_updates')).toBe(1);
  });

  it('разные update_id принимаются независимо от порядка', async () => {
    await seedUser({ userId: '7000500003', isActive: true });
    await seedUser({ userId: '7000500004', isActive: true });

    await postUpdate(privateStartUpdate({ updateId: 3004, userId: 7000500004 }));
    await postUpdate(privateStartUpdate({ updateId: 3003, userId: 7000500003 }));

    expect(await countRows('processed_updates')).toBe(2);
    expect(telegram.calls).toHaveLength(2);
    expect((await readUser('7000500003'))?.private_chat_id).toBe('7000500003');
    expect((await readUser('7000500004'))?.private_chat_id).toBe('7000500004');
  });

  it('изменение выполняет только владелец записи по update_id', async () => {
    await seedUser({ userId: '7000500005', isActive: true });
    await insertProcessedUpdate({ updateId: '3005', ownerToken: 'owner-of-another-request', createdAt: isoDaysAgo(0) });

    const response = await postUpdate(privateStartUpdate({ updateId: 3005, userId: 7000500005 }));

    expect(response.status).toBe(200);
    expect(telegram.calls).toHaveLength(0);
    expect((await readUser('7000500005'))?.private_chat_id).toBeNull();
    expect((await readUpdate('3005'))?.owner_token).toBe('owner-of-another-request');
  });

  it('доступ проверяется при записи: отключённый сотрудник не привязывается даже при свободном чате', async () => {
    await seedUser({ userId: '7000500006', isActive: true });
    await postUpdate(privateStartUpdate({ updateId: 3006, userId: 7000500006 }));
    expect((await readUser('7000500006'))?.private_chat_id).toBe('7000500006');

    await setUserActive('7000500006', false);
    telegram.calls.length = 0;

    const blocked = await postUpdate(privateStartUpdate({ updateId: 3007, userId: 7000500006 }));

    expect(blocked.status).toBe(200);
    expect(telegram.calls[0]?.payload?.text).toContain('Доступ закрыт');
  });

  it('сбой D1 до commit возвращает 5xx и не оставляет записи', async () => {
    await seedUser({ userId: '7000500007', isActive: true });
    const failingDb = {
      prepare: (sql: string) => env.DB.prepare(sql),
      batch: async () => {
        throw new Error('synthetic D1 failure before commit');
      },
    } as unknown as D1Database;

    const request = new Request('https://bot.test/telegram/webhook', {
      method: 'POST',
      headers: { [SECRET_HEADER]: 'synthetic_test_webhook_secret', 'content-type': 'application/json' },
      body: JSON.stringify(privateStartUpdate({ updateId: 3008, userId: 7000500007 })),
    });
    const response = await handleTelegramWebhook(request, {
      DB: failingDb,
      TELEGRAM_BOT_TOKEN: '000000:synthetic-test-token',
      TELEGRAM_WEBHOOK_SECRET: 'synthetic_test_webhook_secret',
    } satisfies Env);

    expect(response.status).toBe(500);
    expect(await countRows('processed_updates')).toBe(0);
    expect((await readUser('7000500007'))?.private_chat_id).toBeNull();
    expect(telegram.calls).toHaveLength(0);
  });

  it('откатывает регистрацию, если вторая операция реального batch() завершилась ошибкой', async () => {
    const userId = '7000500020';
    await seedUser({ userId, isActive: true });
    const update = privateStartUpdate({ updateId: 3020, userId });

    // Настоящая ошибка SQL на второй операции batch(): привязка чата запрещена триггером.
    await env.DB.prepare(
      `CREATE TRIGGER synthetic_bind_failure BEFORE UPDATE ON bot_users
       BEGIN SELECT RAISE(ABORT, 'synthetic bind failure'); END`,
    ).run();

    try {
      const failed = await postUpdate(update);

      expect(failed.status).toBe(500);
      // Регистрация update откатана вместе с неудачной привязкой.
      expect(await readUpdate('3020')).toBeNull();
      expect(await countRows('processed_updates')).toBe(0);
      expect((await readUser(userId))?.private_chat_id).toBeNull();
      expect(telegram.calls).toHaveLength(0);
    } finally {
      await env.DB.prepare('DROP TRIGGER IF EXISTS synthetic_bind_failure').run();
    }

    // Повтор того же update после снятия отказа проходит целиком, один раз.
    const retried = await postUpdate(update);

    expect(retried.status).toBe(200);
    expect(telegram.methods()).toEqual(['sendMessage']);
    expect((await readUser(userId))?.private_chat_id).toBe(userId);
    expect(await countRows('processed_updates')).toBe(1);
    expect((await readUpdate('3020'))?.outcome).toBe('bound');

    const repeated = await postUpdate(update);

    expect(repeated.status).toBe(200);
    expect(telegram.methods()).toEqual(['sendMessage']);
    expect(await countRows('processed_updates')).toBe(1);
  });

  it('сбой ответа Telegram после commit не приводит к повторному изменению', async () => {
    await seedUser({ userId: '7000500008', isActive: true });
    telegram.restore();
    telegram = stubTelegram(() => ({ status: 502, body: { ok: false } }));

    const update = privateStartUpdate({ updateId: 3009, userId: 7000500008 });
    const response = await postUpdate(update);

    expect(response.status).toBe(200);
    expect(telegram.methods()).toEqual(['sendMessage']);
    const committed = await readUser('7000500008');
    expect(committed?.private_chat_id).toBe('7000500008');

    telegram.restore();
    telegram = stubTelegram();
    const repeat = await postUpdate(update);

    expect(repeat.status).toBe(200);
    expect(telegram.calls).toHaveLength(0);
    expect(await readUser('7000500008')).toEqual(committed);
  });

  it('тайм-аут Bot API не отменяет зафиксированную привязку', async () => {
    await seedUser({ userId: '7000500009', isActive: true });
    telegram.restore();
    telegram = stubTelegram(() => ({ networkError: true }));

    const response = await postUpdate(privateStartUpdate({ updateId: 3010, userId: 7000500009 }));

    expect(response.status).toBe(200);
    expect((await readUser('7000500009'))?.private_chat_id).toBe('7000500009');
    expect((await readUpdate('3010'))?.outcome).toBe('bound');
  });

  it('повтор callback не выполняет операцию второй раз', async () => {
    await seedUser({ userId: '7000500010', isActive: true, privateChatId: '7000500010' });
    const update = {
      update_id: 3011,
      callback_query: {
        id: 'synthetic-cb-3011',
        from: { id: 7000500010, is_bot: false, first_name: 'Синтетик' },
        message: { message_id: 55, date: 1765364400, chat: { id: 7000500010, type: 'private' } },
        data: 'open_card',
      },
    };

    await postUpdate(update);
    await postUpdate(update);

    expect(await countRows('processed_updates')).toBe(1);
    expect((await readUser('7000500010'))?.private_chat_id).toBe('7000500010');
  });
});

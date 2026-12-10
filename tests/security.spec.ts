import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findBotUser, BIND_PRIVATE_CHAT_SQL, FIND_BOT_USER_SQL } from '../src/db/users';
import {
  RECORD_OUTCOME_SQL,
  REGISTER_UPDATE_SQL,
  SWEEP_UPDATES_SQL,
} from '../src/db/updates';
import {
  callbackUpdate,
  countRows,
  privateStartUpdate,
  postUpdate,
  postRaw,
  readUpdate,
  readUser,
  SECRET,
  seedUser,
  stubTelegram,
  type TelegramStub,
} from './helpers';

const SYNTHETIC_USER_ID = '7000900001';
const SYNTHETIC_TOKEN = '000000:synthetic-test-token';

describe('K6. SQL использует параметры', () => {
  const statements = [
    BIND_PRIVATE_CHAT_SQL,
    FIND_BOT_USER_SQL,
    REGISTER_UPDATE_SQL,
    RECORD_OUTCOME_SQL,
    SWEEP_UPDATES_SQL,
  ];

  it('не содержит интерполяции значений в текст запроса', () => {
    for (const sql of statements) {
      expect(sql).not.toContain('${');
      expect(sql).toContain('?');
    }
  });

  it('не позволяет подставить SQL через идентификатор пользователя', async () => {
    const telegram = stubTelegram();
    try {
      const response = await postUpdate({
        update_id: 6001,
        message: {
          message_id: 1,
          date: 1765364400,
          chat: { id: `${SYNTHETIC_USER_ID}' OR '1'='1`, type: 'private' },
          from: { id: SYNTHETIC_USER_ID, is_bot: false, first_name: 'Синтетик' },
          text: '/start',
        },
      });
      expect(response.status).toBe(400);
      expect(await countRows('processed_updates')).toBe(0);
      expect(telegram.calls).toHaveLength(0);
    } finally {
      telegram.restore();
    }
  });

  it('не выполняет инъекцию через callback_data', async () => {
    const telegram = stubTelegram();
    try {
      await seedUser({ userId: SYNTHETIC_USER_ID, isActive: true, privateChatId: SYNTHETIC_USER_ID });
      const response = await postUpdate(
        callbackUpdate({
          updateId: 6002,
          userId: SYNTHETIC_USER_ID,
          data: "x'; DELETE FROM bot_users; --",
        }),
      );
      expect(response.status).toBe(200);
      expect(await readUser(SYNTHETIC_USER_ID)).not.toBeNull();
      expect(telegram.calls).toHaveLength(1);
    } finally {
      telegram.restore();
    }
  });

  it('читает пользователя только параметризованным запросом', async () => {
    await seedUser({ userId: SYNTHETIC_USER_ID, isActive: true });
    const { env } = await import('cloudflare:test');
    expect(await findBotUser(env.DB, SYNTHETIC_USER_ID)).not.toBeNull();
    expect(await findBotUser(env.DB, `${SYNTHETIC_USER_ID}' OR '1'='1`)).toBeNull();
  });
});

describe('K6. Логи и ответы без чувствительных данных', () => {
  let telegram: TelegramStub;
  const logs: string[] = [];

  beforeEach(() => {
    telegram = stubTelegram();
    logs.length = 0;
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map((value) => String(value)).join(' '));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    telegram.restore();
  });

  it('не пишет в лог секреты, токены, тела updates и Telegram ID', async () => {
    await seedUser({ userId: SYNTHETIC_USER_ID, isActive: true });

    const responses = [
      await postUpdate(privateStartUpdate({ updateId: 6101, userId: SYNTHETIC_USER_ID })),
      await postUpdate(privateStartUpdate({ updateId: 6102, userId: '7000900002' })),
      await postUpdate(callbackUpdate({ updateId: 6103, userId: SYNTHETIC_USER_ID })),
      await postRaw('{не json'),
      await postUpdate(privateStartUpdate({ updateId: 6104, userId: SYNTHETIC_USER_ID }), {
        secret: 'wrong_synthetic_secret',
      }),
    ];

    const joinedLogs = logs.join('\n');
    const joinedResponses = (
      await Promise.all(responses.map(async (response) => `${response.status} ${await response.text()}`))
    ).join('\n');

    for (const payload of [joinedLogs, joinedResponses]) {
      expect(payload).not.toContain(SYNTHETIC_TOKEN);
      expect(payload).not.toContain(SECRET);
      expect(payload).not.toContain(SYNTHETIC_USER_ID);
      expect(payload).not.toContain('7000900002');
      expect(payload).not.toContain('api.telegram.org');
      expect(payload).not.toContain('Синтетик');
      expect(payload).not.toContain('/start');
      expect(payload).not.toContain('Доступ закрыт');
    }

    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).toMatch(/^\{"event":"telegram_webhook","outcome":"[a-z_]+"\}$/);
    }
  });

  it('не раскрывает данные при сбое Bot API', async () => {
    telegram.restore();
    telegram = stubTelegram(() => ({ status: 500, body: { ok: false } }));
    await seedUser({ userId: SYNTHETIC_USER_ID, isActive: true });

    const response = await postUpdate(privateStartUpdate({ updateId: 6201, userId: SYNTHETIC_USER_ID }));
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(logs.join('\n')).toContain('reply_failed');
    expect(logs.join('\n')).not.toContain(SYNTHETIC_USER_ID);
    expect(body).not.toContain(SYNTHETIC_USER_ID);
  });

  it('пишет итог обработки только из фиксированного набора', async () => {
    await seedUser({ userId: SYNTHETIC_USER_ID, isActive: true });
    await postUpdate(privateStartUpdate({ updateId: 6301, userId: SYNTHETIC_USER_ID }));
    expect((await readUpdate('6301'))?.outcome).toBe('bound');

    await postUpdate(privateStartUpdate({ updateId: 6302, userId: '7000900003' }));
    expect((await readUpdate('6302'))?.outcome).toBe('access_denied');
  });
});

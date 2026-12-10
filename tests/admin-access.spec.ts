import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isAdminUser,
  parseAdminArgument,
  parseAdminCommand,
  parseAdminIds,
  USERS_LIMIT,
  usersText,
} from '../src/bot/admins';
import {
  ACCESS_CLOSED_TEXT,
  ADD_USER_TEXT,
  DELETE_USER_TEXT,
  START_CONFIRMATION_TEXT,
  SUBSCRIBE_INACTIVE_TEXT,
  SUBSCRIBED_TEXT,
  UNSUBSCRIBED_TEXT,
  USERS_EMPTY_TEXT,
  USERS_TITLE,
  USER_NOT_FOUND_TEXT,
  accessClosedWithIdText,
} from '../src/bot/ui';
import {
  countRows,
  privateStartUpdate,
  postUpdate,
  readUpdate,
  readUser,
  seedUser,
  stubTelegram,
  type TelegramStub,
} from './helpers';

/** Значение совпадает с синтетическим `ADMIN_USER_IDS` из vitest.config.ts. */
const ADMIN = '8000000001';
const NOW = '2026-12-11T00:00:00.000Z';

let seq = 3000;

function nextUpdateId(): number {
  seq += 1;
  return seq;
}

async function adminSay(text: string, userId = ADMIN): Promise<void> {
  await postUpdate(privateStartUpdate({ updateId: nextUpdateId(), userId, text }));
}

function lastText(telegram: TelegramStub): string {
  const call = telegram.calls[telegram.calls.length - 1];
  return String(call?.payload?.text ?? '');
}

describe('K1. Разбор ADMIN_USER_IDS и административных команд', () => {
  it('разбирает несколько ID и пробелы вокруг значений', () => {
    expect([...parseAdminIds(' 8000000001 , 8000000002 ')]).toEqual([
      '8000000001',
      '8000000002',
    ]);
  });

  it('игнорирует неверные элементы', () => {
    expect([...parseAdminIds('abc, -5, 1e3, 0, , 8000000003')]).toEqual(['8000000003']);
  });

  it('пустое и отсутствующее значение означают отсутствие администраторов', () => {
    expect(parseAdminIds('').size).toBe(0);
    expect(parseAdminIds(undefined).size).toBe(0);
    expect(isAdminUser(undefined, ADMIN)).toBe(false);
    expect(isAdminUser('', ADMIN)).toBe(false);
    expect(isAdminUser('8000000001,8000000002', '8000000002')).toBe(true);
  });

  it('узнаёт только административные команды и допускает упоминание бота', () => {
    expect(parseAdminCommand('/adduser@racebirthday_bot 7000000010')).toEqual({
      command: 'adduser',
      argument: '7000000010',
    });
    expect(parseAdminCommand('/users')).toEqual({ command: 'users', argument: null });
    expect(parseAdminCommand('/menu')).toBeNull();
    expect(parseAdminCommand('/start')).toBeNull();
    expect(parseAdminCommand('adduser 1')).toBeNull();
    expect(parseAdminCommand(null)).toBeNull();
  });

  it('принимает аргументом только корректный ID', () => {
    expect(parseAdminArgument(' 7000000010 ')).toBe('7000000010');
    expect(parseAdminArgument('abc')).toBeNull();
    expect(parseAdminArgument('-7000000010')).toBeNull();
    expect(parseAdminArgument('')).toBeNull();
    expect(parseAdminArgument(null)).toBeNull();
  });

  it('сводит остаток списка сотрудников в отдельную строку', () => {
    const text = usersText(
      [
        { user_id: '1', is_active: 1, is_subscribed: 1, private_chat_id: '1' },
        { user_id: '2', is_active: 0, is_subscribed: 0, private_chat_id: null },
      ],
      5,
    );
    expect(text.split('\n')).toEqual([
      USERS_TITLE,
      '1 · доступ: да · подписка: да · чат: да',
      '2 · доступ: нет · подписка: нет · чат: нет',
      '…и ещё 3',
    ]);
    expect(usersText([], 0)).toBe(USERS_EMPTY_TEXT);
  });
});

describe('K2–K6. Команды администратора в локальной D1', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('K2. /adduser создаёт активную запись с подпиской, затем меню по /start', async () => {
    await adminSay('/adduser 7000000010');

    expect(lastText(telegram)).toBe(ADD_USER_TEXT);
    const created = await readUser('7000000010');
    expect(created?.is_active).toBe(1);
    expect(created?.is_subscribed).toBe(1);
    expect(created?.private_chat_id).toBeNull();

    telegram.calls.length = 0;
    await postUpdate(privateStartUpdate({ updateId: nextUpdateId(), userId: 7000000010 }));

    expect(lastText(telegram)).toBe(START_CONFIRMATION_TEXT);
    expect(telegram.calls[0]?.payload?.reply_markup).toBeDefined();
    expect((await readUser('7000000010'))?.private_chat_id).toBe('7000000010');
  });

  it('K3. /adduser восстанавливает отключённую запись, сохраняет чат и идемпотентен', async () => {
    await seedUser({
      userId: '7000000011',
      isActive: false,
      isSubscribed: false,
      privateChatId: '7000000011',
      createdAt: NOW,
    });

    await adminSay('/adduser 7000000011');
    const restored = await readUser('7000000011');
    expect(restored?.is_active).toBe(1);
    expect(restored?.is_subscribed).toBe(1);
    expect(restored?.private_chat_id).toBe('7000000011');

    telegram.calls.length = 0;
    await adminSay('/adduser 7000000011');
    const repeated = await readUser('7000000011');
    expect(lastText(telegram)).toBe(ADD_USER_TEXT);
    expect(repeated?.is_active).toBe(1);
    expect(repeated?.is_subscribed).toBe(1);
    expect(repeated?.private_chat_id).toBe('7000000011');
    expect(await countRows('bot_users')).toBe(1);
  });

  it('K4. /deluser отключает доступ и подписку, интерфейс сразу закрыт', async () => {
    await seedUser({
      userId: '7000000012',
      isActive: true,
      isSubscribed: true,
      privateChatId: '7000000012',
    });

    await adminSay('/deluser 7000000012');
    const revoked = await readUser('7000000012');
    expect(lastText(telegram)).toBe(DELETE_USER_TEXT);
    expect(revoked?.is_active).toBe(0);
    expect(revoked?.is_subscribed).toBe(0);
    expect(revoked?.private_chat_id).toBe('7000000012');

    telegram.calls.length = 0;
    await adminSay('/menu', '7000000012');
    expect(lastText(telegram)).toBe(ACCESS_CLOSED_TEXT);
    expect(telegram.calls[0]?.payload?.reply_markup).toBeUndefined();
  });

  it('K5. /sub и /unsub меняют только подписку', async () => {
    await seedUser({
      userId: '7000000013',
      isActive: true,
      isSubscribed: false,
      privateChatId: '7000000013',
    });

    await adminSay('/sub 7000000013');
    expect(lastText(telegram)).toBe(SUBSCRIBED_TEXT);
    const subscribed = await readUser('7000000013');
    expect(subscribed?.is_subscribed).toBe(1);
    expect(subscribed?.is_active).toBe(1);
    expect(subscribed?.private_chat_id).toBe('7000000013');

    await adminSay('/unsub 7000000013');
    expect(lastText(telegram)).toBe(UNSUBSCRIBED_TEXT);
    const unsubscribed = await readUser('7000000013');
    expect(unsubscribed?.is_subscribed).toBe(0);
    expect(unsubscribed?.is_active).toBe(1);
    expect(unsubscribed?.private_chat_id).toBe('7000000013');
  });

  it('K5. неизвестный ID и неверный аргумент дают ответ без записи', async () => {
    await seedUser({
      userId: '7000000014',
      isActive: false,
      isSubscribed: false,
      privateChatId: null,
    });

    await adminSay('/sub 7000000014');
    expect(lastText(telegram)).toBe(SUBSCRIBE_INACTIVE_TEXT);
    expect((await readUser('7000000014'))?.is_subscribed).toBe(0);

    await adminSay('/unsub 7000000015');
    expect(lastText(telegram)).toBe(USER_NOT_FOUND_TEXT);
    expect(await readUser('7000000015')).toBeNull();

    await adminSay('/deluser 7000000015');
    expect(lastText(telegram)).toBe(USER_NOT_FOUND_TEXT);
    expect(await countRows('bot_users')).toBe(1);

    const before = await countRows('bot_users');
    for (const text of ['/adduser', '/adduser abc', '/sub', '/unsub -1', '/deluser 0']) {
      await adminSay(text);
      expect(lastText(telegram)).toContain('/adduser 123456789');
    }
    expect(await countRows('bot_users')).toBe(before);
  });

  it('K6. /users показывает отметки в порядке ID', async () => {
    await seedUser({
      userId: '7000000020',
      isActive: true,
      isSubscribed: false,
      privateChatId: '7000000020',
    });
    await seedUser({
      userId: '7000000009',
      isActive: false,
      isSubscribed: false,
      privateChatId: null,
    });
    await seedUser({
      userId: '7000000010',
      isActive: true,
      isSubscribed: true,
      privateChatId: null,
    });

    await adminSay('/users');
    expect(lastText(telegram).split('\n')).toEqual([
      USERS_TITLE,
      '7000000009 · доступ: нет · подписка: нет · чат: нет',
      '7000000010 · доступ: да · подписка: да · чат: нет',
      '7000000020 · доступ: да · подписка: нет · чат: да',
    ]);

    telegram.calls.length = 0;
    await env.DB.batch(
      Array.from({ length: 101 }, (_, index) =>
        env.DB.prepare(
          `INSERT INTO bot_users (user_id, is_active, is_subscribed, private_chat_id, created_at, updated_at)
           VALUES (?, 1, 0, NULL, ?, ?)`,
        ).bind(String(7100000000 + index), NOW, NOW),
      ),
    );
    await adminSay('/users');
    const lines = lastText(telegram).split('\n');
    expect(lines).toHaveLength(USERS_LIMIT + 2);
    expect(lines[0]).toBe(USERS_TITLE);
    expect(lines[lines.length - 1]).toBe('…и ещё 4');

    telegram.calls.length = 0;
  });

  it('K6. пустой список сотрудников', async () => {
    await adminSay('/users');
    expect(lastText(telegram)).toBe(USERS_EMPTY_TEXT);
  });
});

describe('K7. Команды недоступны не-администратору', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('активный сотрудник получает меню вместо административной команды', async () => {
    await seedUser({
      userId: '7000000030',
      isActive: true,
      privateChatId: '7000000030',
    });

    await adminSay('/adduser 7000000031', '7000000030');

    const text = lastText(telegram);
    expect(text).not.toBe(ADD_USER_TEXT);
    expect(telegram.calls[0]?.payload?.reply_markup).toBeDefined();
    expect(await readUser('7000000031')).toBeNull();
    expect(await countRows('bot_users')).toBe(1);
  });

  it('неизвестный пользователь получает нейтральный отказ без данных', async () => {
    await adminSay('/users', '7000000032');

    const text = lastText(telegram);
    expect(text).toBe(ACCESS_CLOSED_TEXT);
    expect(text).not.toContain('доступ');
    expect(await countRows('bot_users')).toBe(0);
  });

  it('групповой чат не выполняет административную команду', async () => {
    await postUpdate(
      privateStartUpdate({
        updateId: nextUpdateId(),
        userId: ADMIN,
        chatId: -1002000000140,
        chatType: 'group',
        text: '/adduser 7000000033',
      }),
    );

    expect(telegram.calls).toHaveLength(0);
    expect(await countRows('bot_users')).toBe(0);
  });

  it('сообщение от бота не выполняет административную команду', async () => {
    await postUpdate({
      update_id: nextUpdateId(),
      message: {
        message_id: 41,
        date: 1765364400,
        chat: { id: Number(ADMIN), type: 'private' },
        from: { id: Number(ADMIN), is_bot: true, first_name: 'Синтетик' },
        text: '/adduser 7000000034',
      },
    });

    // Ответ нейтральный, как на любую команду без допуска; административных данных нет.
    expect(lastText(telegram)).toBe(ACCESS_CLOSED_TEXT);
    expect(await readUser('7000000034')).toBeNull();
    expect(await countRows('bot_users')).toBe(0);
  });
});

describe('K8. Отказ на /start содержит только ID автора', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('неизвестный пользователь видит свой ID', async () => {
    await postUpdate(privateStartUpdate({ updateId: nextUpdateId(), userId: 7000000040 }));

    const text = lastText(telegram);
    expect(text).toBe(accessClosedWithIdText('7000000040'));
    expect(text).toContain('Ваш Telegram ID: 7000000040');
    expect(text).not.toContain(ADMIN);
  });

  it('отключённый и непривязанный пользователь видит свой ID', async () => {
    await seedUser({ userId: '7000000041', isActive: false });
    await seedUser({ userId: '7000000042', isActive: true, privateChatId: '7000000042' });

    await postUpdate(privateStartUpdate({ updateId: nextUpdateId(), userId: 7000000041 }));
    expect(lastText(telegram)).toBe(accessClosedWithIdText('7000000041'));

    telegram.calls.length = 0;
    await postUpdate(privateStartUpdate({ updateId: nextUpdateId(), userId: 7000000042 }));

    expect(lastText(telegram)).toBe(START_CONFIRMATION_TEXT);
    expect(telegram.calls[0]?.payload?.reply_markup).toBeDefined();
  });

  it('в группе поведение прежнее: ответа нет', async () => {
    await postUpdate(
      privateStartUpdate({
        updateId: nextUpdateId(),
        userId: 7000000043,
        chatId: -1002000000143,
        chatType: 'group',
      }),
    );

    expect(telegram.calls).toHaveLength(0);
  });
});

describe('K9. Повтор update и логи', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
    vi.restoreAllMocks();
  });

  it('повтор команды не повторяет запись и ответ', async () => {
    const updateId = nextUpdateId();
    const update = privateStartUpdate({ updateId, userId: ADMIN, text: '/adduser 7000000050' });

    await postUpdate(update);
    const repeat = await postUpdate(update);

    expect(repeat.status).toBe(200);
    expect(telegram.calls).toHaveLength(1);
    expect(await countRows('processed_updates')).toBe(1);
    expect((await readUpdate(String(updateId)))?.outcome).toBe('admin_command');
    expect((await readUser('7000000050'))?.is_active).toBe(1);
  });

  it('логи содержат только коды исхода', async () => {
    const logged: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(args.map((value) => String(value)).join(' '));
    });

    await adminSay('/adduser 7000000051');
    await adminSay('/users');

    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      expect(line).toMatch(/^\{"event":"telegram_webhook","outcome":"[a-z_]+"\}$/);
      expect(line).not.toContain('7000000051');
      expect(line).not.toContain(ADMIN);
    }
  });
});

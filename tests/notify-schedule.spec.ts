import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import wranglerConfig from '../wrangler.jsonc?raw';
import { CLEANUP_LIMIT, MAX_TICK_OPERATIONS, SEND_WINDOW_START_HOUR } from '../src/notify/budget';
import { localHourOf, sendDateKey } from '../src/notify/local';
import { runNotificationTick } from '../src/notify/tick';
import {
  clearAthletes,
  forbiddenDb,
  localTime,
  readDeliveries,
  seedAthlete,
  seedRecipient,
  stubApi,
  tickEnv,
} from './notify-helpers';

/**
 * K1, K2, K3, K9, K10, K13, K14, K16: расписание, окно, получатели, очистка и логи.
 * D1 локальная, Bot API подменён, время задаётся аргументом.
 */

const TODAY = '2026-03-10';

beforeEach(async () => {
  await clearAthletes();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Окно отправки (K1)', () => {
  it('до 09:00 местного времени ничего не отправляет', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '11.03' });
    const api = stubApi();

    const result = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T08:59:00'),
      telegram: api.client,
    });

    expect(result.code).toBe('notify_window_closed');
    expect(api.calls).toHaveLength(0);
    expect(await readDeliveries()).toHaveLength(0);
  });

  it('в 09:00 местного времени отправляет сводку', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '11.03' });
    const api = stubApi();

    const result = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    expect(result.code).toBe('notify_tick');
    expect(api.methods()).toEqual(['sendMessage']);
    expect(SEND_WINDOW_START_HOUR).toBe(9);
  });

  it('после полуночи прошедший день не досылается', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '10.03' });
    const api = stubApi();

    const result = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-11T00:30:00'),
      telegram: api.client,
    });

    expect(result.code).toBe('notify_window_closed');
    expect(api.calls).toHaveLength(0);
    expect(await readDeliveries()).toHaveLength(0);
  });

  it('на следующий день прошедшее событие не повторяется', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '10.03' });
    const api = stubApi();

    const result = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-11T09:00:00'),
      telegram: api.client,
    });

    expect(result.code).toBe('notify_tick');
    expect(api.calls).toHaveLength(0);
  });
});

describe('Сводка напоминаний (K2)', () => {
  it('включает только спортсменов без фото за 1 и 3 дня', async () => {
    await seedRecipient({ userId: '7001000001' });
    const tomorrow = await seedAthlete({ lastName: 'Иванов', birthDate: '11.03' });
    const inThree = await seedAthlete({ firstName: 'Пётр', lastName: 'Петров', birthDate: '13.03' });
    await seedAthlete({ lastName: 'Сидоров', birthDate: '12.03' });
    await seedAthlete({ lastName: 'Сфотографирован', birthDate: '11.03', photoFileId: 'synthetic-file' });
    await seedAthlete({ lastName: 'Архивный', birthDate: '11.03', isActive: false });
    const api = stubApi();

    const result = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    expect(result.code).toBe('notify_tick');
    expect(api.methods()).toEqual(['sendMessage']);
    const text = String(api.calls[0]?.payload.text);
    expect(text).toContain(`11.03 — завтра: Иванов Александр, #${tomorrow.id.slice(0, 6)}`);
    expect(text).toContain('Фотография пока не добавлена');
    expect(text).toContain(`13.03 — через 3 дн.: Петров Пётр, #${inThree.id.slice(0, 6)}`);
    expect(text).toContain('Фотография отсутствует');
    expect(text).not.toContain('Сидоров');
    expect(text).not.toContain('Сфотографирован');
    expect(text).not.toContain('Архивный');

    const keyboard = (api.calls[0]?.payload.reply_markup as { inline_keyboard: unknown[][] })
      .inline_keyboard;
    expect(keyboard).toEqual([
      [{ text: 'Добавить фотографию', callback_data: `ph:${tomorrow.id}` }],
      [{ text: 'Добавить фотографию', callback_data: `ph:${inThree.id}` }],
    ]);

    const rows = await readDeliveries();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      recipient_user_id: '7001000001',
      kind: 'reminder',
      athlete_id: '',
      send_date: TODAY,
      state: 'sent',
      attempts: 1,
    });
  });

  it('отправляет одну сводку на получателя в день', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedRecipient({ userId: '7001000002' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '11.03' });
    const api = stubApi();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });
    expect(api.calls).toHaveLength(2);

    const second = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T11:00:00'),
      telegram: api.client,
    });

    expect(api.calls).toHaveLength(2);
    expect(second.sent).toBe(0);
    expect(second.skipped).toBe(2);
  });

  it('без подходящих спортсменов сообщения нет', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '11.03', photoFileId: 'synthetic-file' });
    const api = stubApi();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    expect(api.calls).toHaveLength(0);
    expect(await readDeliveries()).toHaveLength(0);
  });

  it('ограничивает сводку тридцатью строками и указывает путь в меню', async () => {
    await seedRecipient({ userId: '7001000001' });
    for (let index = 0; index < 32; index += 1) {
      await seedAthlete({ lastName: `Спортсмен${String(index).padStart(2, '0')}`, birthDate: '11.03' });
    }
    const api = stubApi();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    const text = String(api.calls[0]?.payload.text);
    expect(text).toContain('Ещё 2. Меню → Без фотографий');
    const keyboard = (api.calls[0]?.payload.reply_markup as { inline_keyboard: unknown[] })
      .inline_keyboard;
    expect(keyboard).toHaveLength(30);
  });
});

describe('Фото и напоминания (K3)', () => {
  it('спортсмен с фото в напоминания не попадает', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '13.03', photoFileId: 'synthetic-file' });
    const api = stubApi();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    expect(api.calls).toHaveLength(0);
  });

  it('добавление фото до тика прекращает напоминание', async () => {
    await seedRecipient({ userId: '7001000001' });
    const athlete = await seedAthlete({ lastName: 'Иванов', birthDate: '13.03' });
    const api = stubApi();

    const closed = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T08:00:00'),
      telegram: api.client,
    });
    expect(closed.code).toBe('notify_window_closed');

    await env.DB.prepare('UPDATE athletes SET photo_file_id = ? WHERE id = ?')
      .bind('synthetic-file', athlete.id)
      .run();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    expect(api.calls).toHaveLength(0);
    expect(await readDeliveries()).toHaveLength(0);
  });
});

describe('Получатели (K9)', () => {
  it('отключённый, непривязанный и отписавшийся не получают ничего', async () => {
    await seedRecipient({ userId: '7001000001', isActive: false });
    await seedRecipient({ userId: '7001000002', withChat: false });
    await seedRecipient({ userId: '7001000003', isSubscribed: false });
    await seedAthlete({ lastName: 'Иванов', birthDate: '11.03' });
    const api = stubApi();

    const result = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    expect(result.code).toBe('notify_tick');
    expect(api.calls).toHaveLength(0);
    expect(await readDeliveries()).toHaveLength(0);
  });

  it('отписка прекращает рассылку со следующего тика', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '13.03' });
    const api = stubApi();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });
    expect(api.calls).toHaveLength(1);

    await env.DB.prepare('UPDATE bot_users SET is_subscribed = 0 WHERE user_id = ?')
      .bind('7001000001')
      .run();
    await env.DB.prepare('DELETE FROM notification_deliveries').run();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T10:00:00'),
      telegram: api.client,
    });
    expect(api.calls).toHaveLength(1);
  });
});

describe('Календарные переходы (K10)', () => {
  it('29.02 в невисокосный год отмечается 28.02', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '29.02' });
    const api = stubApi();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2027-02-28T09:00:00'),
      telegram: api.client,
    });

    expect(api.methods()).toEqual(['sendMessage']);
    expect(String(api.calls[0]?.payload.text)).toContain('Сегодня день рождения. Иванов Александр');
    expect((await readDeliveries())[0]).toMatchObject({ kind: 'birthday', send_date: '2027-02-28' });
  });

  it('переход декабря в январь даёт напоминание за 1 и за 3 дня', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '01.01' });
    const api = stubApi();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-12-29T09:00:00'),
      telegram: api.client,
    });
    expect(String(api.calls[0]?.payload.text)).toContain('01.01 — через 3 дн.');

    await env.DB.prepare('DELETE FROM notification_deliveries').run();
    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-12-31T09:00:00'),
      telegram: api.client,
    });
    expect(String(api.calls[1]?.payload.text)).toContain('01.01 — завтра');
  });
});

describe('Пауза (K13)', () => {
  it('NOTIFICATIONS_PAUSED=true не обращается к D1 и Telegram', async () => {
    const api = stubApi();

    const result = await runNotificationTick({
      env: tickEnv({ NOTIFICATIONS_PAUSED: 'true', DB: forbiddenDb() }),
      now: localTime('2026-03-10T12:00:00'),
      telegram: api.client,
    });

    expect(result.code).toBe('notify_paused');
    expect(result.db).toBe(0);
    expect(result.telegram).toBe(0);
    expect(api.calls).toHaveLength(0);
  });

  it('другие значения NOTIFICATIONS_PAUSED не отключают рассылку', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '11.03' });
    const api = stubApi();

    const result = await runNotificationTick({
      env: tickEnv({ NOTIFICATIONS_PAUSED: 'false' }),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    expect(result.code).toBe('notify_tick');
    expect(api.calls).toHaveLength(1);
  });

  it('неверный часовой пояс останавливает тик кодом time_zone_invalid', async () => {
    const api = stubApi();

    const result = await runNotificationTick({
      env: tickEnv({ APP_TIMEZONE: 'Not/AZone', DB: forbiddenDb() }),
      now: localTime('2026-03-10T12:00:00'),
      telegram: api.client,
    });

    expect(result.code).toBe('time_zone_invalid');
    expect(api.calls).toHaveLength(0);
  });
});

describe('Очистка (K14)', () => {
  it('удаляет старые updates и истёкшие сессии, не трогая живые', async () => {
    await seedRecipient({ userId: '7001000001' });
    const api = stubApi();
    const old = '2026-03-01T00:00:00.000Z';

    for (let index = 0; index < 3; index += 1) {
      await env.DB.prepare(
        `INSERT INTO processed_updates (update_id, owner_token, outcome, created_at) VALUES (?, ?, ?, ?)`,
      )
        .bind(String(9000 + index), 'synthetic', 'handled', old)
        .run();
    }
    await env.DB.prepare(
      `INSERT INTO processed_updates (update_id, owner_token, outcome, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind('9500', 'synthetic', 'handled', '2026-03-10T05:00:00.000Z')
      .run();

    for (let index = 0; index < 3; index += 1) {
      await env.DB.prepare(
        `INSERT INTO bot_sessions (user_id, token, step, draft, expires_at, updated_at)
         VALUES (?, ?, ?, '{}', ?, ?)`,
      )
        .bind(`700200000${index}`, 'synthetic', 'search_query', '2026-03-10T05:00:00.000Z', old)
        .run();
    }
    await env.DB.prepare(
      `INSERT INTO bot_sessions (user_id, token, step, draft, expires_at, updated_at)
       VALUES (?, ?, ?, '{}', ?, ?)`,
    )
      .bind('7002000009', 'synthetic', 'search_query', '2026-03-10T20:00:00.000Z', old)
      .run();

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    const updates = await env.DB.prepare('SELECT COUNT(*) AS total FROM processed_updates')
      .first<{ total: number }>();
    expect(updates?.total).toBe(1);
    const sessions = await env.DB.prepare('SELECT COUNT(*) AS total FROM bot_sessions')
      .first<{ total: number }>();
    expect(sessions?.total).toBe(1);
  });

  it('ограничивает очистку порцией за тик', async () => {
    await seedRecipient({ userId: '7001000001' });
    const api = stubApi();
    const old = '2026-03-01T00:00:00.000Z';

    const statements = Array.from({ length: CLEANUP_LIMIT + 20 }, (_unused, index) =>
      env.DB.prepare(
        `INSERT INTO bot_sessions (user_id, token, step, draft, expires_at, updated_at)
         VALUES (?, ?, ?, '{}', ?, ?)`,
      ).bind(`7003000${String(index).padStart(4, '0')}`, 'synthetic', 'search_query', old, old),
    );
    await env.DB.batch(statements);

    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    const sessions = await env.DB.prepare('SELECT COUNT(*) AS total FROM bot_sessions')
      .first<{ total: number }>();
    expect(sessions?.total).toBe(20);
  });
});

describe('Логи и счётчики (K16)', () => {
  it('пишет только код исхода и агрегированные счётчики', async () => {
    await seedRecipient({ userId: '7001000001' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '11.03' });
    const api = stubApi();
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((value: unknown) => {
      lines.push(String(value));
    });

    const result = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    expect(lines).toHaveLength(1);
    const payload = JSON.parse(String(lines[0])) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(
      ['code', 'db', 'event', 'failed', 'sent', 'skipped', 'telegram', 'uncertain'].sort(),
    );
    expect(payload.event).toBe('notifications');
    expect(payload.code).toBe('notify_tick');
    expect(payload.sent).toBe(1);
    expect(payload.db).toBe(result.db);
    expect(payload.telegram).toBe(result.telegram);
    expect(String(lines[0])).not.toContain('Иванов');
    expect(String(lines[0])).not.toContain('7001000001');
    expect(result.db + result.telegram).toBeLessThanOrEqual(MAX_TICK_OPERATIONS);
  });

  it('пауза и закрытое окно тоже дают ровно одну строку лога', async () => {
    const api = stubApi();
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((value: unknown) => {
      lines.push(String(value));
    });

    await runNotificationTick({
      env: tickEnv({ NOTIFICATIONS_PAUSED: 'true' }),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });
    await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T08:00:00'),
      telegram: api.client,
    });

    expect(lines).toHaveLength(2);
    expect(JSON.parse(String(lines[0])).code).toBe('notify_paused');
    expect(JSON.parse(String(lines[1])).code).toBe('notify_window_closed');
  });
});

describe('Расписание Worker', () => {
  it('wrangler.jsonc содержит ежечасный триггер и не включает паузу', () => {
    // Дефолтный `wrangler deploy --dry-run` этой версии не печатает cron-триггер,
    // поэтому разобранный конфиг проверяется тестом.
    const source = wranglerConfig.replace(/^\s*\/\/.*$/gm, '');
    const config = JSON.parse(source) as {
      triggers?: { crons?: string[] };
      vars?: Record<string, string>;
    };

    expect(config.triggers?.crons).toEqual(['0 * * * *']);
    expect(config.vars?.NOTIFICATIONS_PAUSED).toBeUndefined();
  });
});

describe('Местные дата и час', () => {
  it('полночь даёт час 00, а не 24', () => {
    expect(localHourOf(localTime('2026-03-10T00:00:00'), 'Europe/Moscow')).toBe(0);
    expect(localHourOf(localTime('2026-03-10T09:00:00'), 'Europe/Moscow')).toBe(9);
    expect(localHourOf(localTime('2026-03-10T23:59:00'), 'Europe/Moscow')).toBe(23);
  });

  it('ключ дня журнала имеет формат YYYY-MM-DD', () => {
    expect(sendDateKey({ year: 2026, month: 3, day: 9 })).toBe('2026-03-09');
  });
});

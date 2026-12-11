import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_TICK_OPERATIONS } from '../src/notify/budget';
import { runNotificationTick } from '../src/notify/tick';
import {
  clearAthletes,
  countingDb,
  localTime,
  readDeliveries,
  resetNotifyData,
  seedAthlete,
  seedRecipient,
  stubApi,
  tickEnv,
} from './notify-helpers';
import type { StubApiCall, StubApiReply } from './notify-helpers';

/**
 * K4–K8, K11, K12: отправка в день рождения, исходы Telegram, повтор,
 * дубли, изоляция ошибок и предел вызовов на тик.
 * D1 локальная, Bot API подменён, время задаётся аргументом.
 */

const TODAY = '2026-03-10';

beforeEach(async () => {
  await clearAthletes();
});

/** Один активный получатель и один спортсмен с днём рождения сегодня. */
async function seedBirthday(input: { photoFileId?: string; chatId?: string } = {}) {
  await seedRecipient({ userId: '7001000001', chatId: input.chatId });
  return seedAthlete({ lastName: 'Иванов', birthDate: '10.03', photoFileId: input.photoFileId });
}

function tick(now: string, client: ReturnType<typeof stubApi>['client']) {
  return runNotificationTick({ env: tickEnv(), now: localTime(now), telegram: client });
}

function deliver(call: StubApiCall): StubApiReply {
  if (call.method === 'sendPhoto') {
    return { body: { ok: true } };
  }
  return { body: { ok: true } };
}

describe('Уведомление в день рождения (K4)', () => {
  it('с фото отправляет sendPhoto с подписью', async () => {
    const athlete = await seedBirthday({ photoFileId: 'synthetic-file' });
    const api = stubApi(deliver);

    await tick('2026-03-10T09:00:00', api.client);

    expect(api.methods()).toEqual(['sendPhoto']);
    expect(api.calls[0]?.payload.photo).toBe('synthetic-file');
    expect(api.calls[0]?.payload.caption).toBe(
      `Сегодня день рождения. Иванов Александр, #${athlete.id.slice(0, 6)}`,
    );
    expect(api.calls[0]?.payload.reply_markup).toBeUndefined();
  });

  it('без фото отправляет текст с кнопкой добавления', async () => {
    const athlete = await seedBirthday();
    const api = stubApi(deliver);

    await tick('2026-03-10T09:00:00', api.client);

    expect(api.methods()).toEqual(['sendMessage']);
    expect(api.calls[0]?.payload.text).toBe(
      `Сегодня день рождения. Иванов Александр, #${athlete.id.slice(0, 6)}. Пришлите фотографию для поздравления`,
    );
    expect(api.calls[0]?.payload.reply_markup).toEqual({
      inline_keyboard: [[{ text: 'Добавить фотографию', callback_data: `ph:${athlete.id}` }]],
    });
  });
});

describe('Недоступное фото (K5)', () => {
  it('явный 400 от sendPhoto заменяется текстом, карточка не меняется', async () => {
    const athlete = await seedBirthday({ photoFileId: 'synthetic-file' });
    const api = stubApi((call) =>
      call.method === 'sendPhoto' ? { status: 400, body: {} } : { body: { ok: true } },
    );

    const result = await tick('2026-03-10T09:00:00', api.client);

    expect(api.methods()).toEqual(['sendPhoto', 'sendMessage']);
    expect(api.calls[1]?.payload.text).toContain('Пришлите фотографию для поздравления');
    expect(result.sent).toBe(1);

    const row = await env.DB.prepare('SELECT photo_file_id FROM athletes WHERE id = ?')
      .bind(athlete.id)
      .first<{ photo_file_id: string }>();
    expect(row?.photo_file_id).toBe('synthetic-file');
    expect((await readDeliveries())[0]).toMatchObject({ state: 'sent', attempts: 1 });
  });

  it('429 и 5xx от sendPhoto не отправляют текст', async () => {
    for (const status of [429, 500]) {
      await resetNotifyData();
      await seedBirthday({ photoFileId: 'synthetic-file' });
      const api = stubApi(() => ({ status, body: {} }));

      await tick('2026-03-10T09:00:00', api.client);

      expect(api.methods()).toEqual(['sendPhoto']);
      expect(api.calls).toHaveLength(1);
    }
  });
});

describe('Повторы и дубли (K6, K7, K8)', () => {
  it('повторный тик в тот же день не дублирует сообщение', async () => {
    await seedBirthday();
    const api = stubApi(deliver);

    await tick('2026-03-10T09:00:00', api.client);
    const second = await tick('2026-03-10T10:00:00', api.client);
    await tick('2026-03-10T23:00:00', api.client);

    expect(api.calls).toHaveLength(1);
    expect(second.skipped).toBe(1);
    expect(await readDeliveries()).toHaveLength(1);
  });

  it('параллельные тики не создают второго сообщения', async () => {
    await seedBirthday();
    const api = stubApi(deliver);

    const results = await Promise.all([
      tick('2026-03-10T09:00:00', api.client),
      tick('2026-03-10T09:00:00', api.client),
    ]);

    expect(api.calls).toHaveLength(1);
    expect(results.reduce((sum, item) => sum + item.sent, 0)).toBe(1);
    expect(results.reduce((sum, item) => sum + item.skipped, 0)).toBe(1);
  });

  it('явный 4xx даёт failed и до трёх попыток за день', async () => {
    await seedBirthday();
    const api = stubApi(() => ({ status: 400, body: {} }));

    const first = await tick('2026-03-10T09:00:00', api.client);
    expect(first.failed).toBe(1);
    expect((await readDeliveries())[0]).toMatchObject({ state: 'failed', attempts: 1, outcome: 'rejected' });

    await tick('2026-03-10T10:00:00', api.client);
    expect((await readDeliveries())[0]).toMatchObject({ state: 'failed', attempts: 2 });

    await tick('2026-03-10T11:00:00', api.client);
    expect((await readDeliveries())[0]).toMatchObject({ state: 'failed', attempts: 3 });

    const fourth = await tick('2026-03-10T12:00:00', api.client);
    expect(fourth.failed).toBe(0);
    expect(fourth.skipped).toBe(1);
    expect(api.calls).toHaveLength(3);
  });

  it('429 даёт failed с повтором', async () => {
    await seedBirthday();
    const api = stubApi(() => ({ status: 429, body: {} }));

    await tick('2026-03-10T09:00:00', api.client);

    expect((await readDeliveries())[0]).toMatchObject({
      state: 'failed',
      attempts: 1,
      outcome: 'rate_limited',
    });
  });

  it('403 закрывает день без повтора', async () => {
    await seedBirthday();
    const api = stubApi(() => ({ status: 403, body: {} }));

    await tick('2026-03-10T09:00:00', api.client);
    expect((await readDeliveries())[0]).toMatchObject({
      state: 'failed',
      attempts: 3,
      outcome: 'forbidden',
    });

    const second = await tick('2026-03-10T10:00:00', api.client);
    expect(second.skipped).toBe(1);
    expect(api.calls).toHaveLength(1);
  });

  it('тайм-аут, сеть и 5xx дают uncertain без повтора', async () => {
    const cases: Array<{ reply: () => StubApiReply; outcome: string }> = [
      { reply: () => ({ hang: true }), outcome: 'timeout' },
      { reply: () => ({ throwNetwork: true }), outcome: 'network' },
      { reply: () => ({ status: 503, body: {} }), outcome: 'server_error' },
    ];

    for (const item of cases) {
      await resetNotifyData();
      await seedBirthday();
      const api = stubApi(item.reply);

      await tick('2026-03-10T09:00:00', api.client);
      expect((await readDeliveries())[0]).toMatchObject({
        state: 'uncertain',
        attempts: 1,
        outcome: item.outcome,
      });

      const second = await tick('2026-03-10T10:00:00', api.client);
      expect(second.skipped).toBe(1);
      expect(api.calls).toHaveLength(1);
    }
  });
});

describe('Изоляция ошибок (K11)', () => {
  it('сбой одного получателя не блокирует остальных', async () => {
    await seedRecipient({ userId: '7001000001', chatId: '7001000001' });
    await seedRecipient({ userId: '7001000002', chatId: '7001000002' });
    await seedAthlete({ lastName: 'Иванов', birthDate: '10.03' });
    const api = stubApi((call) =>
      call.payload.chat_id === '7001000001' ? { throwNetwork: true } : { body: { ok: true } },
    );

    const result = await tick('2026-03-10T09:00:00', api.client);

    expect(result.uncertain).toBe(1);
    expect(result.sent).toBe(1);
    const rows = await readDeliveries();
    expect(rows.map((row) => row.state)).toEqual(['uncertain', 'sent']);
  });
});

describe('Предел вызовов на тик (K12)', () => {
  it('константа предела равна сорока вызовам D1 и Telegram', () => {
    expect(MAX_TICK_OPERATIONS).toBe(40);
  });

  it('не превышает предел и переносит остаток на следующий тик', async () => {
    await seedRecipient({ userId: '7001000001' });
    for (let index = 0; index < 15; index += 1) {
      await seedAthlete({
        lastName: `Спортсмен${String(index).padStart(2, '0')}`,
        birthDate: '10.03',
      });
    }

    const api = stubApi(deliver);
    const counted = countingDb(env.DB);
    const first = await runNotificationTick({
      env: tickEnv({ DB: counted.db }),
      now: localTime('2026-03-10T09:00:00'),
      telegram: api.client,
    });

    expect(first.db + first.telegram).toBeLessThanOrEqual(MAX_TICK_OPERATIONS);
    expect(first.db).toBe(counted.count());
    expect(first.telegram).toBe(api.calls.length);
    expect(first.sent).toBe(11);

    const second = await runNotificationTick({
      env: tickEnv(),
      now: localTime('2026-03-10T11:00:00'),
      telegram: api.client,
    });

    expect(second.db + second.telegram).toBeLessThanOrEqual(MAX_TICK_OPERATIONS);
    expect(first.sent + second.sent).toBe(15);
    expect(api.calls).toHaveLength(15);
    const rows = await readDeliveries();
    expect(rows).toHaveLength(15);
    expect(rows.every((row) => row.state === 'sent')).toBe(true);
  });

  it('журнал хранит местный день и номер попытки', async () => {
    await seedBirthday();
    const api = stubApi(deliver);

    await tick('2026-03-10T09:00:00', api.client);

    expect((await readDeliveries())[0]).toMatchObject({
      recipient_user_id: '7001000001',
      kind: 'birthday',
      send_date: TODAY,
      state: 'sent',
      attempts: 1,
      outcome: 'sent',
    });
  });
});

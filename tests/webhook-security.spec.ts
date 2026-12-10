import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/bot/types';
import { handleTelegramWebhook, MAX_UPDATE_BYTES, SECRET_HEADER, WEBHOOK_PATH } from '../src/bot/webhook';
import { readLimitedBody, timingSafeEqual } from '../src/bot/security';
import {
  countRows,
  SECRET,
  privateStartUpdate,
  postRaw,
  postUpdate,
  stubTelegram,
  type TelegramStub,
} from './helpers';

const URL_UNDER_TEST = `https://bot.test${WEBHOOK_PATH}`;
const BOT_TOKEN = '000000:synthetic-test-token';

function configuredEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: SECRET,
    ...overrides,
  };
}

/** Запрос, который падает при любом обращении к телу: доказывает, что до тела дело не дошло. */
function unreadableBodyRequest(secret: string): Request {
  return {
    headers: new Headers({ [SECRET_HEADER]: secret, 'content-type': 'application/json' }),
    get body(): ReadableStream<Uint8Array> {
      throw new Error('synthetic body must not be read');
    },
  } as unknown as Request;
}

describe('K2. Маршрут webhook', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('отклоняет не-POST метод на маршруте', async () => {
    const get = await SELF.fetch(URL_UNDER_TEST, { method: 'GET' });
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');

    const put = await SELF.fetch(URL_UNDER_TEST, { method: 'PUT', body: '{}' });
    expect(put.status).toBe(405);
    expect(telegram.calls).toHaveLength(0);
  });

  it('не обслуживает посторонние маршруты', async () => {
    const other = await SELF.fetch('https://bot.test/other', { method: 'POST' });
    expect(other.status).toBe(404);
    expect(telegram.calls).toHaveLength(0);
  });

  it('обрабатывает POST на маршруте webhook', async () => {
    const response = await postUpdate(privateStartUpdate({ updateId: 1101, userId: 7000100001 }));
    expect(response.status).toBe(200);
  });
});

describe('K2. Секрет проверяется до чтения тела', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('отклоняет запрос без секретного заголовка', async () => {
    const response = await postUpdate(privateStartUpdate({ updateId: 1201, userId: 7000200001 }), {
      secret: null,
    });
    expect(response.status).toBe(401);
    expect(await countRows('processed_updates')).toBe(0);
    expect(telegram.calls).toHaveLength(0);
  });

  it('отклоняет неверный секрет, не читая тело', async () => {
    const request = unreadableBodyRequest('wrong_synthetic_secret');

    const response = await handleTelegramWebhook(request, configuredEnv());

    expect(response.status).toBe(401);
    expect(await countRows('processed_updates')).toBe(0);
    expect(telegram.calls).toHaveLength(0);
  });

  it('отклоняет запрос без секретного заголовка, не читая тело', async () => {
    const request = {
      headers: new Headers({ 'content-type': 'application/json' }),
      get body(): ReadableStream<Uint8Array> {
        throw new Error('synthetic body must not be read');
      },
    } as unknown as Request;

    const response = await handleTelegramWebhook(request, configuredEnv());

    expect(response.status).toBe(401);
    expect(telegram.calls).toHaveLength(0);
  });

  it('отклоняет неверный секрет раньше проверки размера и разбора JSON', async () => {
    const oversized = new Request(URL_UNDER_TEST, {
      method: 'POST',
      headers: {
        [SECRET_HEADER]: 'wrong_synthetic_secret',
        'content-type': 'application/json',
        'content-length': String(MAX_UPDATE_BYTES * 4),
      },
      body: '{не json',
    });
    const badJson = new Request(URL_UNDER_TEST, {
      method: 'POST',
      headers: { [SECRET_HEADER]: 'wrong_synthetic_secret', 'content-type': 'application/json' },
      body: '{не json',
    });

    expect((await handleTelegramWebhook(oversized, configuredEnv())).status).toBe(401);
    expect((await handleTelegramWebhook(badJson, configuredEnv())).status).toBe(401);
  });

  it('сравнивает секреты за постоянное время', () => {
    expect(timingSafeEqual(SECRET, SECRET)).toBe(true);
    expect(timingSafeEqual(SECRET, `${SECRET}x`)).toBe(false);
    expect(timingSafeEqual(`${SECRET}x`, SECRET)).toBe(false);
    expect(timingSafeEqual('', SECRET)).toBe(false);
  });
});

describe('K2. Отсутствующая конфигурация закрывает обработку', () => {
  it('возвращает 503 без токена и секрета', async () => {
    const request = new Request(URL_UNDER_TEST, {
      method: 'POST',
      headers: { [SECRET_HEADER]: SECRET, 'content-type': 'application/json' },
      body: JSON.stringify(privateStartUpdate({ updateId: 1301, userId: 7000300001 })),
    });
    const response = await handleTelegramWebhook(request, { DB: env.DB });
    expect(response.status).toBe(503);
    expect(await countRows('processed_updates')).toBe(0);
  });

  it('возвращает 503 при пустых и некорректных значениях', async () => {
    const request = new Request(URL_UNDER_TEST, {
      method: 'POST',
      headers: { [SECRET_HEADER]: SECRET, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(
      (await handleTelegramWebhook(request, configuredEnv({ TELEGRAM_BOT_TOKEN: '' }))).status,
    ).toBe(503);
    expect(
      (
        await handleTelegramWebhook(
          request,
          configuredEnv({ TELEGRAM_WEBHOOK_SECRET: 'not a valid secret!' }),
        )
      ).status,
    ).toBe(503);
    expect(
      (await handleTelegramWebhook(request, configuredEnv({ TELEGRAM_BOT_TOKEN: 'bad-token' })))
        .status,
    ).toBe(503);
  });
});

describe('K2. Ограничение и валидация входа', () => {
  let telegram: TelegramStub;

  beforeEach(() => {
    telegram = stubTelegram();
  });

  afterEach(() => {
    telegram.restore();
  });

  it('ограничивает фактический размер тела, а не только заголовок', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < 8; index += 1) {
          controller.enqueue(new Uint8Array(1024));
        }
        controller.close();
      },
    });
    const request = new Request(URL_UNDER_TEST, {
      method: 'POST',
      headers: { [SECRET_HEADER]: SECRET, 'content-type': 'application/json' },
      body: stream,
    });

    const result = await readLimitedBody(request, 4096);
    expect(result.status).toBe('too_large');
  });

  it('отклоняет тело больше лимита', async () => {
    const bigText = 'x'.repeat(MAX_UPDATE_BYTES + 1024);
    const response = await postRaw(
      JSON.stringify(privateStartUpdate({ updateId: 1401, userId: 7000400001, text: bigText })),
    );
    expect(response.status).toBe(413);
    expect(await countRows('processed_updates')).toBe(0);
    expect(telegram.calls).toHaveLength(0);
  });

  it('отклоняет невалидный JSON', async () => {
    const response = await postRaw('{не json');
    expect(response.status).toBe(400);
    expect(await countRows('processed_updates')).toBe(0);
    expect(telegram.calls).toHaveLength(0);
  });

  it('отклоняет неверные типы полей', async () => {
    const badUpdates: unknown[] = [
      {},
      { update_id: 'abc' },
      { update_id: -5, message: {} },
      { update_id: 1402, message: { chat: { id: 'x', type: 'private' }, text: '/start' } },
      { update_id: 1403, message: { chat: { id: 7000400002, type: 'unknown' }, text: '/start' } },
      { update_id: 1404, message: { chat: { id: 7000400002, type: 'private' }, from: { id: 'x' } } },
      { update_id: 1405, callback_query: { id: 5 } },
      { update_id: 1406, callback_query: { id: 'cb', data: 42 } },
      [],
      'update',
    ];

    for (const update of badUpdates) {
      const response = await postUpdate(update);
      expect(response.status).toBe(400);
    }
    expect(await countRows('processed_updates')).toBe(0);
    expect(telegram.calls).toHaveLength(0);
  });

  it('пропускает неподдерживаемое событие без записи и вызова Telegram', async () => {
    const response = await postUpdate({ update_id: 1407, edited_message: { message_id: 1 } });
    expect(response.status).toBe(200);
    expect(await countRows('processed_updates')).toBe(0);
    expect(telegram.calls).toHaveLength(0);
  });
});

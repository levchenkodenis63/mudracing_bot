import { describe, expect, it } from 'vitest';
import {
  createTelegramClient,
  DEFAULT_TIMEOUT_MS,
  TELEGRAM_API_BASE,
} from '../src/bot/telegram';

const TOKEN = '000000:synthetic-test-token';

function client(
  fetchImpl: typeof fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
) {
  return createTelegramClient({ token: TOKEN, fetchImpl, timeoutMs });
}

describe('Минимальный клиент Telegram', () => {
  it('вызывает sendMessage и проверяет HTTP и поле ok', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const result = await client(fetchImpl).sendMessage({ chatId: '7000800001', text: 'тест' });

    expect(result).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${TELEGRAM_API_BASE}/bot${TOKEN}/sendMessage`);
    expect(calls[0]?.body).toEqual({ chat_id: '7000800001', text: 'тест' });
  });

  // TSK-005: `http_error` сообщает HTTP-статус, чтобы рассылка отличала 400, 403, 429 и 5xx.
  it('отклоняет ответ с ошибкой HTTP и сообщает статус', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch;
    expect(await client(fetchImpl).sendMessage({ chatId: '1', text: 'т' })).toEqual({
      ok: false,
      code: 'http_error',
      status: 500,
    });
  });

  it('сообщает статусы 400, 403 и 429 без тела ответа', async () => {
    for (const status of [400, 403, 429]) {
      const fetchImpl = (async () =>
        new Response('{}', { status })) as unknown as typeof fetch;
      expect(await client(fetchImpl).sendPhoto({ chatId: '1', photo: 'f' })).toEqual({
        ok: false,
        code: 'http_error',
        status,
      });
    }
  });

  it('отклоняет ответ без поля ok', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ ok: false, description: 'synthetic' }), {
        status: 200,
      })) as unknown as typeof fetch;
    expect(await client(fetchImpl).sendMessage({ chatId: '1', text: 'т' })).toEqual({
      ok: false,
      code: 'api_error',
    });
  });

  it('отклоняет ответ, который не является JSON', async () => {
    const fetchImpl = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch;
    expect(await client(fetchImpl).sendMessage({ chatId: '1', text: 'т' })).toEqual({
      ok: false,
      code: 'api_error',
    });
  });

  it('прерывает вызов по тайм-ауту', async () => {
    const fetchImpl = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;

    const result = await client(fetchImpl, 10).sendMessage({ chatId: '1', text: 'т' });

    expect(result).toEqual({ ok: false, code: 'timeout' });
  });

  it('отличает сетевую ошибку от тайм-аута', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('synthetic network failure');
    }) as unknown as typeof fetch;

    expect(await client(fetchImpl).sendMessage({ chatId: '1', text: 'т' })).toEqual({
      ok: false,
      code: 'network',
    });
  });

  it('отвечает на callback без текста, если он не передан', async () => {
    const bodies: unknown[] = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    await client(fetchImpl).answerCallbackQuery({ callbackQueryId: 'synthetic-callback' });

    expect(bodies).toEqual([{ callback_query_id: 'synthetic-callback' }]);
  });

  it('не возвращает токен в результате вызова', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
    const result = await client(fetchImpl).sendMessage({ chatId: '1', text: 'т' });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});

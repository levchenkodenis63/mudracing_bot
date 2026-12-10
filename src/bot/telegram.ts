/**
 * Минимальный клиент Telegram Bot API на стандартном fetch.
 * Нужны только sendMessage и answerCallbackQuery: тайм-аут, проверка HTTP-статуса и поля ok.
 * URL с токеном, тело update и Telegram ID в сообщения об ошибках не попадают.
 */

export type TelegramErrorCode = 'timeout' | 'network' | 'http_error' | 'api_error';

export type TelegramResult =
  | { ok: true }
  | { ok: false; code: TelegramErrorCode };

export interface TelegramClient {
  sendMessage(input: { chatId: string; text: string }): Promise<TelegramResult>;
  answerCallbackQuery(input: { callbackQueryId: string; text?: string }): Promise<TelegramResult>;
}

/** Базовый адрес Bot API без токена. */
export const TELEGRAM_API_BASE = 'https://api.telegram.org';
export const DEFAULT_TIMEOUT_MS = 5000;

export interface TelegramClientOptions {
  token: string;
  timeoutMs?: number;
  /** Подмена исходящего fetch в тестах; по умолчанию используется глобальный fetch. */
  fetchImpl?: typeof fetch;
}

export function createTelegramClient(options: TelegramClientOptions): TelegramClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  async function call(method: string, payload: Record<string, unknown>): Promise<TelegramResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${TELEGRAM_API_BASE}/bot${options.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        return { ok: false, code: 'http_error' };
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return { ok: false, code: 'api_error' };
      }
      if (typeof body !== 'object' || body === null) {
        return { ok: false, code: 'api_error' };
      }
      if ((body as { ok?: unknown }).ok !== true) {
        return { ok: false, code: 'api_error' };
      }
      return { ok: true };
    } catch {
      return { ok: false, code: controller.signal.aborted ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    sendMessage(input) {
      return call('sendMessage', { chat_id: input.chatId, text: input.text });
    },
    answerCallbackQuery(input) {
      const payload: Record<string, unknown> = { callback_query_id: input.callbackQueryId };
      if (typeof input.text === 'string' && input.text.length > 0) {
        payload.text = input.text;
      }
      return call('answerCallbackQuery', payload);
    },
  };
}
